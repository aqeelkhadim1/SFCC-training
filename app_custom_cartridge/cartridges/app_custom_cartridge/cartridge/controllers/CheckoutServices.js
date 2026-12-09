'use strict';

/* global request */

var server = require('server');
var BasketMgr = require('dw/order/BasketMgr');
var Locale = require('dw/util/Locale');
var Resource = require('dw/web/Resource');
var Transaction = require('dw/system/Transaction');
var URLUtils = require('dw/web/URLUtils');
var AccountModel = require('*/cartridge/models/account');
var OrderModel = require('*/cartridge/models/order');
var csrfProtection = require('*/cartridge/scripts/middleware/csrf');
var checkoutHelpers = require('*/cartridge/scripts/checkout/checkoutHelpers');
var validationHelpers = require('*/cartridge/scripts/helpers/basketValidationHelpers');
var emailHelpers = require('*/cartridge/scripts/helpers/emailHelpers');
var hooksHelper = require('*/cartridge/scripts/helpers/hooks');
var loyalty = require('*/cartridge/scripts/helpers/loyalty');

server.extend(module.superModule);

server.prepend('PlaceOrder', server.middleware.https, function (req, res, next) {
    checkoutHelpers.captureRedemption(BasketMgr.getCurrentBasket());
    return next();
});

server.append('PlaceOrder', function (req, res, next) {
    var data = res.getViewData();
    if (!data.error) {
        return next();
    }

    if (request.custom.noPaymentBillingRequired) {
        res.setViewData({
            errorStage: { stage: 'payment', step: 'billingAddress' },
            errorMessage: Resource.msg('error.loyalty.billing.required', 'loyalty', null)
        });
    } else if (request.custom.loyaltyRedemptionError || request.custom.checkoutPaymentRefresh) {
        res.setViewData({
            cartError: true,
            redirectUrl: URLUtils.https('Checkout-Begin', 'stage', 'payment').toString(),
            errorStage: null,
            errorMessage: request.custom.loyaltyRedemptionError
                ? Resource.msg('error.loyalty.redemption.changed', 'loyalty', null) : data.errorMessage
        });
    }
    return next();
});

server.post('SubmitNoPayment', server.middleware.https, csrfProtection.validateAjaxRequest, function (req, res, next) {
    var basket = BasketMgr.getCurrentBasket();
    var failure = { error: true, fieldErrors: [], serverErrors: [] };
    var validBasket = basket && !validationHelpers.validateProducts(basket).error;
    if (!validBasket || !emailHelpers.validateEmail(basket.customerEmail)) {
        failure.cartError = true;
        failure.redirectUrl = URLUtils.https(validBasket ? 'Checkout-Begin' : 'Cart-Show').toString();
        res.json(failure);
        return next();
    }

    var billingForm = server.forms.getForm('billing');
    var address = billingForm.addressFields;
    failure.fieldErrors = [
        checkoutHelpers.validateBillingForm(address),
        checkoutHelpers.validateFields(billingForm.contactInfoFields)
    ].filter(function (errors) { return Object.keys(errors).length; });
    if (failure.fieldErrors.length) {
        res.json(failure);
        return next();
    }

    var hadRedemption = basket.custom.loyaltyPointsToRedeem || loyalty.getRedemptionAdjustments(basket).length;
    Transaction.wrap(function () {
        checkoutHelpers.copyBillingAddressToBasket({
            firstName: address.firstName.value,
            lastName: address.lastName.value,
            address1: address.address1.value,
            address2: address.address2.value,
            city: address.city.value,
            postalCode: address.postalCode.value,
            stateCode: address.states ? address.states.stateCode.value : null,
            countryCode: { value: address.country.value }
        }, basket);
        basket.billingAddress.setPhone(billingForm.contactInfoFields.phone.value);
        checkoutHelpers.recalculateBasket(basket);
    });

    var redemptionRemoved = hadRedemption && !basket.custom.loyaltyPointsToRedeem;
    if (!loyalty.isZeroPayable(basket) || redemptionRemoved) {
        failure.cartError = true;
        failure.redirectUrl = URLUtils.https('Checkout-Begin', 'stage', 'payment').toString();
        res.json(failure);
        return next();
    }

    checkoutHelpers.confirmNoPaymentBilling(req, basket);
    var usingMultiShipping = req.session.privacyCache.get('usingMultiShipping');
    if (usingMultiShipping && basket.shipments.length < 2) {
        req.session.privacyCache.set('usingMultiShipping', false);
        usingMultiShipping = false;
    }
    hooksHelper('app.customer.subscription', 'subscribeTo', [billingForm.subscribe.checked, basket.customerEmail], function () {});
    res.json({
        error: false,
        customer: new AccountModel(req.currentCustomer),
        order: new OrderModel(basket, {
            usingMultiShipping: usingMultiShipping,
            countryCode: Locale.getLocale(req.locale.id).country,
            containerView: 'basket'
        })
    });
    return next();
});

server.post('UpdateLoyaltyRedemption', server.middleware.https, csrfProtection.validateAjaxRequest, function (req, res, next) {
    var basket = BasketMgr.getCurrentBasket();
    var reason = loyalty.updateRedemption(basket, req.currentCustomer.raw, req.form.action, req.form.points);
    if (reason) {
        res.setStatusCode(400);
        res.json({
            error: true,
            reason: reason,
            errorMessage: Resource.msg('error.loyalty.' + reason, 'loyalty', Resource.msg('error.loyalty.update', 'loyalty', null))
        });
        return next();
    }

    var Totals = require('*/cartridge/models/totals');
    res.setStatusCode(200);
    res.json({ error: false, totals: new Totals(basket) });
    return next();
});

module.exports = server.exports();
