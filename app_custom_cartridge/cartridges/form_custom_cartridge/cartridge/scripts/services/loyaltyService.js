/* eslint-disable */
// @ts-nocheck
'use strict';

var LocalServiceRegistry = require('dw/svc/LocalServiceRegistry');
var Logger = require('dw/system/Logger').getLogger('loyalty', 'service');

var DEFAULT_MOCK_BALANCE = 50;

/**
 * Loyalty Service registered with LocalServiceRegistry for BM service ID "loyalty.service".
 * Supports getBalance, redeemPoints, and earnPoints in both Live and Mocked modes.
 */
var service = LocalServiceRegistry.createService('loyalty.service', {
    createRequest: function (svc, params) {
        var options = params || {};
        var baseUrl = svc.configuration.credential.URL;
        var action = options.action || 'getBalance';
        var endpointMap = {
            getBalance: baseUrl + '/loyalty/balance/' + encodeURIComponent(options.customerNo || ''),
            redeemPoints: baseUrl + '/loyalty/redeem',
            earnPoints: baseUrl + '/loyalty/earn'
        };
        var isPost = action === 'redeemPoints' || action === 'earnPoints';

        svc.setURL(endpointMap[action] || endpointMap.getBalance);
        svc.setRequestMethod(isPost ? 'POST' : 'GET');
        svc.addHeader('Accept', 'application/json');

        if (isPost) {
            svc.addHeader('Content-Type', 'application/json; charset=UTF-8');
            return JSON.stringify(options);
        }
        return null;
    },

    parseResponse: function (svc, client) {
        if (!client || !client.text) {
            return null;
        }
        try {
            return JSON.parse(client.text);
        } catch (e) {
            Logger.error('Failed to parse loyalty service response: {0}', e.message);
            return null;
        }
    },

    mockFull: function (svc, params) {
        var options = params || {};
        var action = options.action || 'getBalance';
        var currentBalance = typeof options.currentBalance === 'number'
            ? options.currentBalance
            : DEFAULT_MOCK_BALANCE;
        var pointValue = typeof options.pointValue === 'number' && options.pointValue > 0
            ? options.pointValue
            : 1;

        if (action === 'redeemPoints') {
            var pointsToRedeem = Number(options.pointsToRedeem) || 0;
            if (pointsToRedeem <= 0 || pointsToRedeem > currentBalance) {
                return {
                    ok: false,
                    action: 'redeemPoints',
                    customerNo: options.customerNo || '',
                    errorMessage: 'Insufficient loyalty points balance',
                    source: 'mockFull'
                };
            }
            var redeemResp = {
                ok: true,
                action: 'redeemPoints',
                customerNo: options.customerNo || '',
                orderNo: options.orderNo || '',
                redeemedPoints: pointsToRedeem,
                discountAmount: Number(options.discountAmount) || (pointsToRedeem * pointValue),
                remainingBalance: currentBalance - pointsToRedeem,
                transactionId: 'LOY-' + (options.orderNo || 'ORD') + '-' + Date.now(),
                source: 'mockFull'
            };
            Logger.info('Mock loyalty redeemPoints: {0}', JSON.stringify(redeemResp));
            return redeemResp;
        }

        if (action === 'earnPoints') {
            var earnedPoints = Math.max(0, Math.floor(Number(options.earnedPoints) || 0));
            var earnResp = {
                ok: true,
                action: 'earnPoints',
                customerNo: options.customerNo || '',
                orderNo: options.orderNo || '',
                earnedPoints: earnedPoints,
                newBalance: currentBalance + earnedPoints,
                transactionId: 'LOY-EARN-' + (options.orderNo || 'ORD') + '-' + Date.now(),
                source: 'mockFull'
            };
            Logger.info('Mock loyalty earnPoints: {0}', JSON.stringify(earnResp));
            return earnResp;
        }

        var balanceResp = {
            ok: true,
            action: 'getBalance',
            customerNo: options.customerNo || '',
            balance: currentBalance,
            pointValue: pointValue,
            source: 'mockFull'
        };
        Logger.info('Mock loyalty getBalance: {0}', JSON.stringify(balanceResp));
        return balanceResp;
    },

    getRequestLogMessage: function (request) {
        return typeof request === 'string' ? request : JSON.stringify(request || {});
    },

    getResponseLogMessage: function (response) {
        return typeof response === 'string' ? response : JSON.stringify(response || {});
    }
});

module.exports = {
    getService: function () {
        return service;
    }
};
