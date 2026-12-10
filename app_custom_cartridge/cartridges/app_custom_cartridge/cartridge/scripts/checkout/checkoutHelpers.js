'use strict';

/* global customer, request */

var Logger = require('dw/system/Logger');
var Resource = require('dw/web/Resource');
var Order = require('dw/order/Order');
var OrderMgr = require('dw/order/OrderMgr');
var Transaction = require('dw/system/Transaction');
var MessageDigest = require('dw/crypto/MessageDigest');
var Encoding = require('dw/crypto/Encoding');
var Bytes = require('dw/util/Bytes');
var emailHelpers = require('*/cartridge/scripts/helpers/emailHelpers');
var loyalty = require('*/cartridge/scripts/helpers/loyalty');
var baseHelpers = module.superModule;
var BILLING_CONFIRMATION = 'loyaltyNoPaymentBilling';

var checkoutHelpers = {};
Object.keys(baseHelpers).forEach(function (key) {
    checkoutHelpers[key] = baseHelpers[key];
});

/**
 * Read the basket selection and applied discount as request-safe values.
 * @param {dw.order.Basket} basket - current basket
 * @returns {?Object} redemption state when a selection or adjustment exists
 */
function getBasketRedemption(basket) {
    var points = basket.custom.loyaltyPointsToRedeem || 0;
    var adjustments = loyalty.getRedemptionAdjustments(basket);
    if (!points && !adjustments.length) {
        return null;
    }
    var price = adjustments.length === 1 ? adjustments[0].basePrice : null;
    return {
        basketId: basket.UUID,
        customerNo: basket.customerNo,
        points: points,
        amount: price && price.available ? -price.value : null,
        currency: price && price.available ? price.currencyCode : null
    };
}

/**
 * Access native request-local storage shared by the controller and checkout helpers.
 * @returns {?Object} request attributes
 */
function getRequestData() {
    return typeof request === 'undefined' ? null : request.custom;
}

/**
 * Save the selected points and discount before native PlaceOrder recalculates.
 * @param {?dw.order.Basket} basket - current basket, if present
 */
checkoutHelpers.captureRedemption = function (basket) {
    var requestData = getRequestData();
    requestData.loyaltyRedemptionSnapshot = JSON.stringify(basket ? getBasketRedemption(basket) : null);
};

/**
 * Return checkout-specific fields to merge into the native PlaceOrder response.
 * @param {Object} result - native PlaceOrder response
 * @returns {Object} error fields to apply, if any
 */
checkoutHelpers.getPlaceOrderError = function (result) {
    var requestData = result.error && getRequestData();
    if (!requestData) {
        return {};
    }

    if (requestData.noPaymentBillingRequired) {
        return {
            errorStage: { stage: 'payment', step: 'billingAddress' },
            errorMessage: Resource.msg('error.loyalty.billing.required', 'loyalty', null)
        };
    }
    if (requestData.loyaltyRedemptionError || requestData.checkoutPaymentRefresh) {
        var URLUtils = require('dw/web/URLUtils');
        return {
            cartError: true,
            redirectUrl: URLUtils.https('Checkout-Begin', 'stage', 'payment').toString(),
            errorStage: null,
            errorMessage: requestData.loyaltyRedemptionError
                ? Resource.msg('error.loyalty.redemption.changed', 'loyalty', null) : result.errorMessage
        };
    }
    return {};
};

/**
 * Identify the validated billing details independently of the platform's modification timestamp.
 * @param {dw.order.Basket} basket - current basket
 * @returns {?string} billing confirmation key
 */
function getBillingConfirmation(basket) {
    var address = basket.billingAddress;
    if (!address || !address.phone || !emailHelpers.validateEmail(basket.customerEmail)) {
        return null;
    }

    var details = JSON.stringify([
        basket.customerEmail, address.firstName, address.lastName, address.address1,
        address.address2, address.city, address.postalCode, address.stateCode,
        address.countryCode && address.countryCode.value, address.phone
    ]);
    var digest = new MessageDigest(MessageDigest.DIGEST_SHA_256);
    return basket.UUID + ':' + Encoding.toHex(digest.digestBytes(new Bytes(details, 'UTF-8')));
}

/**
 * Apply or remove loyalty points and return updated checkout totals or an error.
 * @param {Object} req - SFRA request
 * @param {?dw.order.Basket} basket - current basket, if present
 * @returns {Object} HTTP status and redemption response body
 */
checkoutHelpers.updateLoyaltyRedemption = function (req, basket) {
    var reason = loyalty.updateRedemption(basket, req.currentCustomer.raw, req.form.action, req.form.points);
    if (reason) {
        return {
            statusCode: 400,
            body: {
                error: true,
                reason: reason,
                errorMessage: Resource.msg('error.loyalty.' + reason, 'loyalty', Resource.msg('error.loyalty.update', 'loyalty', null))
            }
        };
    }

    var Totals = require('*/cartridge/models/totals');
    return { statusCode: 200, body: { error: false, totals: new Totals(basket) } };
};

/**
 * Save validated billing details for a zero-payable basket.
 * @param {Object} req - SFRA request
 * @param {?dw.order.Basket} basket - current basket, if present
 * @returns {Object} billing submission result
 */
checkoutHelpers.submitNoPayment = function (req, basket) {
    var URLUtils = require('dw/web/URLUtils');
    var validationHelpers = require('*/cartridge/scripts/helpers/basketValidationHelpers');
    var failure = { error: true, fieldErrors: [], serverErrors: [] };
    var validBasket = basket && !validationHelpers.validateProducts(basket).error;
    if (!validBasket || !emailHelpers.validateEmail(basket.customerEmail)) {
        failure.cartError = true;
        failure.redirectUrl = URLUtils.https(validBasket ? 'Checkout-Begin' : 'Cart-Show').toString();
        return failure;
    }

    var billingForm = require('server').forms.getForm('billing');
    var address = billingForm.addressFields;
    failure.fieldErrors = [
        checkoutHelpers.validateBillingForm(address),
        checkoutHelpers.validateFields(billingForm.contactInfoFields)
    ].filter(function (errors) { return Object.keys(errors).length; });
    if (failure.fieldErrors.length) {
        return failure;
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
        return failure;
    }

    req.session.privacyCache.set(BILLING_CONFIRMATION, getBillingConfirmation(basket));
    var usingMultiShipping = req.session.privacyCache.get('usingMultiShipping');
    if (usingMultiShipping && basket.shipments.length < 2) {
        req.session.privacyCache.set('usingMultiShipping', false);
        usingMultiShipping = false;
    }

    var hooksHelper = require('*/cartridge/scripts/helpers/hooks');
    var AccountModel = require('*/cartridge/models/account');
    var OrderModel = require('*/cartridge/models/order');
    var Locale = require('dw/util/Locale');
    hooksHelper('app.customer.subscription', 'subscribeTo', [billingForm.subscribe.checked, basket.customerEmail], function () {});
    return {
        error: false,
        customer: new AccountModel(req.currentCustomer),
        order: new OrderModel(basket, {
            usingMultiShipping: usingMultiShipping,
            countryCode: Locale.getLocale(req.locale.id).country,
            containerView: 'basket'
        })
    };
};

/**
 * Validate that the final basket still matches the selected redemption before payment.
 * @param {Object} req - SFRA request
 * @param {dw.order.Basket} basket - current basket after final recalculation
 * @returns {Object} native payment validation result with an error flag
 */
checkoutHelpers.validatePayment = function (req, basket) {
    var requestData = getRequestData();
    var redemption = getBasketRedemption(basket);
    var snapshot = requestData && requestData.loyaltyRedemptionSnapshot;
    var redemptionChanged = snapshot && snapshot !== JSON.stringify(redemption);
    if (redemptionChanged || (redemption && (!snapshot || !loyalty.validateAppliedRedemption(
        basket, redemption.points, req.currentCustomer.raw, loyalty.getPreferences()
    ).ok))) {
        if (requestData) {
            requestData.loyaltyRedemptionError = true;
        }
        return { error: true };
    }

    var confirmedBilling = req.session.privacyCache.get(BILLING_CONFIRMATION);
    var noPaymentRequired = loyalty.isZeroPayable(basket);
    if (noPaymentRequired) {
        var billingConfirmation = getBillingConfirmation(basket);
        if (!billingConfirmation || billingConfirmation !== confirmedBilling) {
            requestData.noPaymentBillingRequired = true;
            return { error: true };
        }
        if (basket.paymentInstruments.length) {
            Transaction.wrap(function () { basket.removeAllPaymentInstruments(); });
        }
        requestData.zeroPayableOrder = true;
    }

    var result = noPaymentRequired ? { error: false } : baseHelpers.validatePayment(req, basket);
    if (result.error && !basket.paymentInstruments.length
        && (redemption || (confirmedBilling && confirmedBilling.split(':')[0] === basket.UUID))) {
        requestData.checkoutPaymentRefresh = true;
    } else if (redemption && !result.error) {
        requestData.loyaltyValidatedRedemption = snapshot;
    }
    return result;
};

/**
 * Fail an unplaced order in a separate transaction, allowing the platform to reopen its basket.
 * @param {dw.order.Order} order - order whose placement or setup failed
 */
function failUnplacedOrder(order) {
    if (order.status.value === Order.ORDER_STATUS_CREATED) {
        var failureStatus = Transaction.wrap(function () {
            return OrderMgr.failOrder(order, true);
        });
        if (failureStatus.isError()) {
            Logger.error('Unable to fail unplaced order {0}.', order.orderNo);
        }
    }
}

/**
 * Copy the accepted basket redemption to the order before payment authorization.
 * @param {dw.order.Basket} basket - final basket
 * @returns {?dw.order.Order} created order or null on validation or creation failure
 */
checkoutHelpers.createOrder = function (basket) {
    var requestData = getRequestData();
    var redemption = getBasketRedemption(basket);
    var validatedRedemption = requestData && requestData.loyaltyValidatedRedemption;
    if ((redemption || validatedRedemption) && validatedRedemption !== JSON.stringify(redemption)) {
        if (requestData) {
            requestData.loyaltyRedemptionError = true;
        }
        return null;
    }

    var order = baseHelpers.createOrder(basket);
    if (order && requestData && requestData.zeroPayableOrder
        && (!loyalty.isZeroPayable(order) || order.paymentInstruments.length)) {
        Logger.error('Created order {0} has an unexpected total or payment instrument.', order.orderNo);
        failUnplacedOrder(order);
        return null;
    }
    if (!order || !redemption) {
        return order;
    }
    try {
        Transaction.wrap(function () {
            var adjustments = loyalty.getRedemptionAdjustments(order);
            var price = adjustments.length === 1 ? adjustments[0].basePrice : null;
            if (order.customerNo !== redemption.customerNo || !price || !price.available
                || price.currencyCode !== redemption.currency || -price.value !== redemption.amount) {
                throw new Error('Created order does not match the validated basket redemption.');
            }
            var custom = order.custom;
            custom.loyaltyPointsRedeemed = redemption.points;
            custom.loyaltyDiscountAmount = redemption.amount;
        });
        return order;
    } catch (e) {
        Logger.error('Unable to transfer redemption to order {0}: {1}', order.orderNo, e.message);
        failUnplacedOrder(order);
        return null;
    }
};

/**
 * Bypass authorization for a zero-payable order verified during PlaceOrder.
 * @param {dw.order.Order} order - order to authorize
 * @param {string} orderNumber - order number
 * @returns {Object} payment result with an error flag
 */
checkoutHelpers.handlePayments = function (order, orderNumber) {
    var requestData = getRequestData();
    return requestData && requestData.zeroPayableOrder
        ? { error: false } : baseHelpers.handlePayments(order, orderNumber);
};

/**
 * Place an eligible shopper's order and award points in the same transaction.
 * @param {dw.order.Order} order - authorized order to place
 * @param {Object} fraudDetectionStatus - native fraud check result
 * @returns {Object} native placement result with an error flag
 */
checkoutHelpers.placeOrder = function (order, fraudDetectionStatus) {
    var shopper = typeof customer === 'undefined' ? null : customer;
    var custom = order.custom;
    var hasRedemption = Boolean(custom.loyaltyPointsRedeemed || custom.loyaltyDiscountAmount
        || loyalty.getRedemptionAdjustments(order).length);
    var preferences = hasRedemption || loyalty.isLoyaltyCustomer(order, shopper)
        ? loyalty.getPreferences() : null;
    if (!preferences || (!hasRedemption && !preferences.enabled)) {
        return baseHelpers.placeOrder(order, fraudDetectionStatus);
    }
    if (order.status.value !== Order.ORDER_STATUS_CREATED) {
        return { error: true };
    }

    try {
        Transaction.wrap(function () {
            loyalty.recordOrderPoints(order, shopper, preferences, hasRedemption);
            var status = OrderMgr.placeOrder(order);
            if (status.isError()) {
                throw new Error('Order placement returned an error.');
            }

            order.setConfirmationStatus(fraudDetectionStatus.status === 'flag'
                ? Order.CONFIRMATION_STATUS_NOTCONFIRMED : Order.CONFIRMATION_STATUS_CONFIRMED);
            order.setExportStatus(Order.EXPORT_STATUS_READY);
        });
        return { error: false };
    } catch (e) {
        Logger.error('Loyalty order placement failed for order {0}: {1}', order.orderNo, e.message);
        failUnplacedOrder(order);
        return { error: true };
    }
};

module.exports = checkoutHelpers;
