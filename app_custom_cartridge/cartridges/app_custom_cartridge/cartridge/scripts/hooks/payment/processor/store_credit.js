'use strict';

var collections = require('*/cartridge/scripts/util/collections');
var Resource = require('dw/web/Resource');
var Transaction = require('dw/system/Transaction');
var Money = require('dw/value/Money');
var storeCredit = require('*/cartridge/scripts/helpers/storeCredit');

var METHOD = storeCredit.METHOD;

/**
 * Builds the standard SFRA payment hook response.
 * @param {string} [errorKey] - Resource key for an unsuccessful payment
 * @returns {Object} Payment hook result
 */
function paymentResult(errorKey) {
    return {
        fieldErrors: [],
        serverErrors: errorKey ? [Resource.msg(errorKey, 'checkout', null)] : [],
        error: !!errorKey
    };
}

/**
 * Replaces the basket's Store Credit instrument with the checkout amount.
 * @param {dw.order.Basket} basket - Current basket
 * @param {Object} paymentInformation - Calculated payment information with amount as dw.value.Money
 * @param {string} paymentMethodID - Selected payment method
 * @returns {Object} Payment hook result
 */
function Handle(basket, paymentInformation, paymentMethodID) {
    var amount = paymentInformation && paymentInformation.amount;
    if (paymentMethodID !== METHOD || !(amount instanceof Money) || !amount.available || amount.value <= 0
        || amount.currencyCode !== basket.currencyCode) {
        return paymentResult('error.payment.not.valid');
    }

    try {
        Transaction.wrap(function () {
            collections.forEach(basket.getPaymentInstruments(METHOD), function (instrument) {
                basket.removePaymentInstrument(instrument);
            });
            basket.createPaymentInstrument(METHOD, amount);
        });
    } catch (e) {
        return paymentResult('error.technical');
    }

    return paymentResult();
}

/**
 * Records authorization for the Store Credit instrument on the order.
 * @param {string} orderNumber - Order number supplied by SFRA
 * @param {dw.order.OrderPaymentInstrument} paymentInstrument - Order payment instrument
 * @param {dw.order.PaymentProcessor} paymentProcessor - Store Credit processor
 * @returns {Object} Payment hook result
 */
function Authorize(orderNumber, paymentInstrument, paymentProcessor) {
    if (paymentInstrument.paymentMethod !== METHOD || paymentProcessor.ID !== storeCredit.PROCESSOR) {
        return paymentResult('error.payment.not.valid');
    }

    try {
        Transaction.wrap(function () {
            var paymentTransaction = paymentInstrument.paymentTransaction;
            paymentTransaction.setTransactionID(orderNumber);
            paymentTransaction.setPaymentProcessor(paymentProcessor);
        });
    } catch (e) {
        return paymentResult('error.technical');
    }

    return paymentResult();
}

exports.Handle = Handle;
exports.Authorize = Authorize;
