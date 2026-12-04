/* eslint-disable */
// @ts-nocheck
'use strict';

var server = require('server');
server.extend(module.superModule);

var csrfProtection = require('*/cartridge/scripts/middleware/csrf');

/**
 * Builds and emits a uniform JSON response for Loyalty apply/remove AJAX actions.
 */
function sendLoyaltyJsonResponse(req, res, currentBasket, loyaltyHelper, errorMessage) {
    var Locale = require('dw/util/Locale');
    var OrderModel = require('*/cartridge/models/order');

    var usingMultiShipping = Boolean(req.session.privacyCache.get('usingMultiShipping'));
    var currentLocale = Locale.getLocale(req.locale.id);
    var viewData = res.getViewData();
    var csrfToken = viewData.csrf ? viewData.csrf.token : null;

    var orderModel = new OrderModel(currentBasket, {
        usingMultiShipping: usingMultiShipping,
        countryCode: currentLocale.country,
        containerView: 'basket'
    });
    var loyaltyData = loyaltyHelper.getCheckoutLoyaltyData(
        currentBasket,
        req.currentCustomer ? req.currentCustomer.raw : null,
        true
    );

    if (errorMessage) {
        res.setStatusCode(400);
        res.json({
            error: true,
            errorMessage: errorMessage,
            order: orderModel,
            loyalty: loyaltyData,
            csrfToken: csrfToken
        });
        return;
    }

    res.json({
        error: false,
        order: orderModel,
        loyalty: loyaltyData,
        csrfToken: csrfToken
    });
}

function handleEmptyBasket(res) {
    var URLUtils = require('dw/web/URLUtils');
    res.setStatusCode(500);
    res.json({
        error: true,
        redirectUrl: URLUtils.url('Cart-Show').toString()
    });
}

/**
 * CheckoutServices-ApplyLoyaltyPoints : Validates and applies loyalty points on basket.
 */
server.post(
    'ApplyLoyaltyPoints',
    server.middleware.https,
    csrfProtection.validateAjaxRequest,
    csrfProtection.generateToken,
    function (req, res, next) {
        var BasketMgr = require('dw/order/BasketMgr');
        var basketCalculationHelpers = require('*/cartridge/scripts/helpers/basketCalculationHelpers');
        var COHelpers = require('*/cartridge/scripts/checkout/checkoutHelpers');
        var loyaltyHelper = require('*/cartridge/scripts/helpers/loyaltyHelper');

        var currentBasket = BasketMgr.getCurrentBasket();
        if (!currentBasket) {
            handleEmptyBasket(res);
            return next();
        }

        var result = loyaltyHelper.applyLoyaltyPoints(
            currentBasket,
            req.currentCustomer ? req.currentCustomer.raw : null,
            req.form.points,
            basketCalculationHelpers,
            COHelpers
        );

        sendLoyaltyJsonResponse(
            req,
            res,
            currentBasket,
            loyaltyHelper,
            result.error ? result.message : null
        );
        return next();
    }
);

/**
 * CheckoutServices-RemoveLoyaltyPoints : Clears loyalty points from the current basket.
 */
server.post(
    'RemoveLoyaltyPoints',
    server.middleware.https,
    csrfProtection.validateAjaxRequest,
    csrfProtection.generateToken,
    function (req, res, next) {
        var BasketMgr = require('dw/order/BasketMgr');
        var basketCalculationHelpers = require('*/cartridge/scripts/helpers/basketCalculationHelpers');
        var COHelpers = require('*/cartridge/scripts/checkout/checkoutHelpers');
        var loyaltyHelper = require('*/cartridge/scripts/helpers/loyaltyHelper');

        var currentBasket = BasketMgr.getCurrentBasket();
        if (!currentBasket) {
            handleEmptyBasket(res);
            return next();
        }

        loyaltyHelper.removeLoyaltyPoints(currentBasket, basketCalculationHelpers, COHelpers);
        sendLoyaltyJsonResponse(req, res, currentBasket, loyaltyHelper, null);
        return next();
    }
);

/**
 * Pre-validates applied loyalty points right before PlaceOrder runs so balance cannot be exceeded.
 */
server.prepend('PlaceOrder', function (req, res, next) {
    var BasketMgr = require('dw/order/BasketMgr');
    var Resource = require('dw/web/Resource');
    var loyaltyHelper = require('*/cartridge/scripts/helpers/loyaltyHelper');

    var currentBasket = BasketMgr.getCurrentBasket();
    if (currentBasket && currentBasket.custom && Number(currentBasket.custom.loyaltyPointsUsed) > 0) {
        var customerObj = req.currentCustomer ? req.currentCustomer.raw : null;
        if (!loyaltyHelper.isRegisteredCustomer(customerObj)) {
            res.json({
                error: true,
                errorMessage: Resource.msg('error.loyalty.not.registered', 'loyalty', null)
            });
            this.emit('route:Complete', req, res);
            return;
        }
        var balanceInfo = loyaltyHelper.fetchLoyaltyBalance(customerObj);
        var used = Number(currentBasket.custom.loyaltyPointsUsed);
        if (used > balanceInfo.balance) {
            res.json({
                error: true,
                errorMessage: Resource.msgf('error.loyalty.insufficient.balance', 'loyalty', null, balanceInfo.balance)
            });
            this.emit('route:Complete', req, res);
            return;
        }
    }

    next();
});

/**
 * Extends CheckoutServices-PlaceOrder to finalize loyalty point redemption and award
 * newly earned points via mocked service after the order has been placed successfully.
 */
server.append('PlaceOrder', function (req, res, next) {
    var OrderMgr = require('dw/order/OrderMgr');
    var loyaltyHelper = require('*/cartridge/scripts/helpers/loyaltyHelper');

    var viewData = res.getViewData();
    if (!viewData.error && viewData.orderID && viewData.orderToken) {
        var order = OrderMgr.getOrder(viewData.orderID, viewData.orderToken);
        if (order) {
            viewData.loyaltyRedemption = loyaltyHelper.finalizeOrderLoyalty(
                order,
                req.currentCustomer ? req.currentCustomer.raw : null
            );
            res.setViewData(viewData);
        }
    }

    return next();
});

module.exports = server.exports();
