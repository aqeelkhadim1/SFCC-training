'use strict';

/* global request */

var server = require('server');
var BasketMgr = require('dw/order/BasketMgr');
var Resource = require('dw/web/Resource');
var csrfProtection = require('*/cartridge/scripts/middleware/csrf');
var checkoutHelpers = require('*/cartridge/scripts/checkout/checkoutHelpers');
var loyalty = require('*/cartridge/scripts/helpers/loyalty');

server.extend(module.superModule);

server.prepend('PlaceOrder', server.middleware.https, function (req, res, next) {
    checkoutHelpers.captureRedemption(BasketMgr.getCurrentBasket());
    return next();
});

server.append('PlaceOrder', function (req, res, next) {
    if (request.custom.loyaltyRedemptionError && res.getViewData().error) {
        res.setViewData({
            errorStage: null,
            errorMessage: Resource.msg('error.loyalty.redemption.changed', 'loyalty', null)
        });
    }
    return next();
});

server.post('UpdateLoyaltyRedemption', server.middleware.https, csrfProtection.validateAjaxRequest, function (req, res, next) {
    var basket = BasketMgr.getCurrentBasket();
    var result = loyalty.updateRedemptionResponse(basket, req.currentCustomer.raw, req.form.action, req.form.points);
    res.setStatusCode(result.statusCode);
    res.json(result.body);
    return next();
});

module.exports = server.exports();
