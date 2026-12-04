/* eslint-disable */
// @ts-nocheck
'use strict';

var server = require('server');
server.extend(module.superModule);

/**
 * Extends Checkout-Begin to attach registered customer's Loyalty balance & applied state.
 */
server.append('Begin', function (req, res, next) {
    var BasketMgr = require('dw/order/BasketMgr');
    var loyaltyHelper = require('*/cartridge/scripts/helpers/loyaltyHelper');

    var currentBasket = BasketMgr.getCurrentBasket();
    var viewData = res.getViewData();
    viewData.loyalty = loyaltyHelper.getCheckoutLoyaltyData(
        currentBasket,
        req.currentCustomer ? req.currentCustomer.raw : null,
        false
    );
    res.setViewData(viewData);

    return next();
});

module.exports = server.exports();
