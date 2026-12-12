'use strict';

var server = require('server');
var BasketMgr = require('dw/order/BasketMgr');
var csrfProtection = require('*/cartridge/scripts/middleware/csrf');
var checkoutHelpers = require('*/cartridge/scripts/checkout/checkoutHelpers');

server.extend(module.superModule);

server.append('SubmitPayment', function (req, res, next) {
    this.on('route:BeforeComplete', function (paymentRequest, paymentResponse) {
        var result = paymentResponse.getViewData();
        if (result.error === false) {
            var credit = result.order.totals.storeCredit;
            checkoutHelpers.confirmPayment(paymentRequest, BasketMgr.getCurrentBasket(), credit && credit.value, credit && credit.remainingValue);
        }
    });
    return next();
});

server.prepend('PlaceOrder', server.middleware.https, function (req, res, next) {
    checkoutHelpers.captureRedemption(BasketMgr.getCurrentBasket());
    return next();
});

server.append('PlaceOrder', function (req, res, next) {
    res.setViewData(checkoutHelpers.getPlaceOrderError(res.getViewData()));
    return next();
});

server.post('SubmitNoPayment', server.middleware.https, csrfProtection.validateAjaxRequest, function (req, res, next) {
    var responseData = checkoutHelpers.submitNoPayment(req, BasketMgr.getCurrentBasket());
    res.json(responseData);
    return next();
});

server.post('UpdateLoyaltyRedemption', server.middleware.https, csrfProtection.validateAjaxRequest, function (req, res, next) {
    var result = checkoutHelpers.updateLoyaltyRedemption(req, BasketMgr.getCurrentBasket());
    if (result.body.totals) {
        var renderTemplateHelper = require('*/cartridge/scripts/renderTemplateHelper');
        result.body.orderSummaryHtml = renderTemplateHelper.getRenderedHtml(
            { order: { totals: result.body.totals } },
            'checkout/orderTotalSummary'
        );
    }
    res.setStatusCode(result.statusCode);
    res.json(result.body);
    return next();
});

module.exports = server.exports();
