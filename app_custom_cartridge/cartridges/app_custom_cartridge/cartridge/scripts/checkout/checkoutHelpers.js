'use strict';

/* global customer, request */

var Logger = require('dw/system/Logger');
var HookMgr = require('dw/system/HookMgr');
var Resource = require('dw/web/Resource');
var Order = require('dw/order/Order');
var OrderMgr = require('dw/order/OrderMgr');
var PaymentInstrument = require('dw/order/PaymentInstrument');
var PaymentMgr = require('dw/order/PaymentMgr');
var Transaction = require('dw/system/Transaction');
var MessageDigest = require('dw/crypto/MessageDigest');
var Encoding = require('dw/crypto/Encoding');
var Bytes = require('dw/util/Bytes');
var collections = require('*/cartridge/scripts/util/collections');
var emailHelpers = require('*/cartridge/scripts/helpers/emailHelpers');
var loyalty = require('*/cartridge/scripts/helpers/loyalty');
var storeCredit = require('*/cartridge/scripts/helpers/storeCredit');
var baseHelpers = module.superModule;
var BILLING_CONFIRMATION = 'loyaltyNoPaymentBilling';
var STORE_CREDIT_QUOTE = 'storeCreditPaymentQuote';
var CARD = PaymentInstrument.METHOD_CREDIT_CARD;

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
 * Identify the split accepted during billing submission.
 * @param {dw.order.Basket} basket - Current basket
 * @param {?number} amount - Applied Store Credit, if any
 * @param {?number} remaining - Card remainder, if any
 * @returns {?string} Server-side quote for this basket
 */
function getStoreCreditQuote(basket, amount, remaining) {
    return basket && amount
        ? [basket.UUID, basket.customerNo, basket.currencyCode, amount, remaining].join(':') : null;
}

/**
 * Remember the payment split and billing confirmation after a successful submission.
 * @param {Object} req - SFRA request
 * @param {dw.order.Basket} basket - Current basket
 * @param {?number} amount - Store Credit amount shown on the payment response
 * @param {?number} remaining - Card remainder shown on the payment response
 */
checkoutHelpers.confirmPayment = function (req, basket, amount, remaining) {
    var cache = req.session.privacyCache;
    cache.set(STORE_CREDIT_QUOTE, getStoreCreditQuote(basket, amount, remaining));
    if (basket && remaining === 0) {
        cache.set(BILLING_CONFIRMATION, getBillingConfirmation(basket));
    }
};

/**
 * Apply or remove loyalty points and return updated checkout totals or an error.
 * @param {Object} req - SFRA request
 * @param {?dw.order.Basket} basket - current basket, if present
 * @returns {Object} HTTP status and redemption response body
 */
checkoutHelpers.updateLoyaltyRedemption = function (req, basket) {
    var reason = loyalty.updateRedemption(basket, req.currentCustomer.raw, req.form.action, req.form.points);
    var Totals = require('*/cartridge/models/totals');
    if (reason) {
        var body = {
            error: true,
            reason: reason,
            errorMessage: Resource.msg('error.loyalty.' + reason, 'loyalty', Resource.msg('error.loyalty.update', 'loyalty', null))
        };
        if (reason === 'store-credit-covers-total') {
            body.totals = new Totals(basket);
        }
        return { statusCode: 400, body: body };
    }

    return { statusCode: 200, body: { error: false, totals: new Totals(basket) } };
};

/**
 * Save validated billing details when no card is needed.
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
    var payment = storeCredit.getPayment(basket, req.currentCustomer.raw);
    var zeroPayable = loyalty.isZeroPayable(basket);
    if ((!zeroPayable && (!payment || payment.remaining.value)) || redemptionRemoved) {
        failure.cartError = true;
        failure.redirectUrl = URLUtils.https('Checkout-Begin', 'stage', 'payment').toString();
        return failure;
    }

    checkoutHelpers.confirmPayment(req, basket, payment && payment.amount.value, 0);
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
 * Validate the card against its share of the total when Store Credit is applied.
 * @param {Object} req - SFRA request
 * @param {dw.order.Basket} basket - Current basket
 * @param {dw.value.Money} remaining - Amount charged to the card
 * @returns {Object} Native payment validation result
 */
function validateRemainingPayment(req, basket, remaining) {
    var cards = basket.getPaymentInstruments(CARD);
    var method = PaymentMgr.getPaymentMethod(CARD);
    var paymentCard = cards.length === 1 && PaymentMgr.getPaymentCard(collections.first(cards).creditCardType);
    var shopper = req.currentCustomer.raw;
    var country = req.geolocation.countryCode;
    return { error: !paymentCard || !method
        || !PaymentMgr.getApplicablePaymentMethods(shopper, country, remaining.value).contains(method)
        || !method.getApplicablePaymentCards(shopper, country, remaining.value).contains(paymentCard) };
}

/**
 * Validate the final basket against the loyalty selection and submitted payment.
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
    var zeroPayable = loyalty.isZeroPayable(basket);
    var payment = storeCredit.getPayment(basket, req.currentCustomer.raw);
    var quote = payment && getStoreCreditQuote(basket, payment.amount.value, payment.remaining.value);
    var acceptedQuote = req.session.privacyCache.get(STORE_CREDIT_QUOTE);
    acceptedQuote = acceptedQuote && acceptedQuote.indexOf(basket.UUID + ':') === 0 ? acceptedQuote : null;
    if (quote !== acceptedQuote) {
        requestData.checkoutPaymentRefresh = true;
        return { error: true };
    }

    var cardRequired = !zeroPayable && (!payment || payment.remaining.value > 0);
    if (!cardRequired) {
        var billingConfirmation = getBillingConfirmation(basket);
        if (!billingConfirmation || billingConfirmation !== confirmedBilling) {
            requestData.noPaymentBillingRequired = true;
            return { error: true };
        }
    }
    if (zeroPayable) {
        if (basket.paymentInstruments.length) {
            Transaction.wrap(function () { basket.removeAllPaymentInstruments(); });
        }
        requestData.zeroPayableOrder = true;
    }

    var result = { error: false };
    if (cardRequired) {
        result = payment ? validateRemainingPayment(req, basket, payment.remaining) : baseHelpers.validatePayment(req, basket);
    }
    if (result.error && !basket.paymentInstruments.length
        && (redemption || (confirmedBilling && confirmedBilling.split(':')[0] === basket.UUID))) {
        requestData.checkoutPaymentRefresh = true;
    } else if (redemption && !result.error) {
        requestData.loyaltyValidatedRedemption = snapshot;
    }
    if (payment && !result.error) {
        requestData.storeCreditOrderQuote = quote;
    }
    return result;
};

/**
 * Preserve native payment calculation for regular checkout and set split amounts where required.
 * @param {dw.order.Basket} basket - Current basket
 * @returns {Object} Native payment calculation result
 */
checkoutHelpers.calculatePaymentTransaction = function (basket) {
    var payment = storeCredit.getPayment(basket, typeof customer === 'undefined' ? null : customer);
    var requestData = getRequestData();
    var orderQuote = requestData && requestData.storeCreditOrderQuote;
    if (orderQuote && (!payment || orderQuote !== getStoreCreditQuote(basket, payment.amount.value, payment.remaining.value))) {
        requestData.checkoutPaymentRefresh = true;
        return { error: true };
    }
    if (!payment) {
        return baseHelpers.calculatePaymentTransaction(basket);
    }

    try {
        Transaction.wrap(function () {
            var cards = basket.getPaymentInstruments(CARD);
            if (payment.remaining.value) {
                collections.first(cards).paymentTransaction.setAmount(payment.remaining);
            } else {
                collections.forEach(cards, function (card) { basket.removePaymentInstrument(card); });
            }

            // Keep native basket payment views card-only; stage Store Credit just before order creation.
            if (orderQuote && HookMgr.callHook('app.payment.processor.' + storeCredit.PROCESSOR.toLowerCase(),
                'Handle', basket, { amount: payment.amount }, storeCredit.METHOD).error) {
                throw new Error('Unable to create Store Credit payment instrument.');
            }
        });
    } catch (e) {
        Logger.error('Unable to calculate Store Credit payments for basket {0}: {1}', basket.UUID, e.message);
        return { error: true };
    }

    return { error: false };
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
 * Verify the approved split was transferred intact before native authorization.
 * @param {dw.order.Order} order - Order created from the basket
 * @param {dw.value.Money} total - Approved basket total
 * @param {dw.value.Money} amount - Approved Store Credit amount
 * @returns {boolean} Whether the order carries the expected payment instruments and amounts
 */
function matchesStoreCreditOrder(order, total, amount) {
    var credit = order.getPaymentInstruments(storeCredit.METHOD);
    var cards = order.getPaymentInstruments(CARD);
    var remaining = total.subtract(amount);
    return order.totalGrossPrice.compareTo(total) === 0
        && credit.length === 1 && collections.first(credit).paymentTransaction.amount.compareTo(amount) === 0
        && order.paymentInstruments.length === cards.length + 1
        && (remaining.value ? cards.length === 1 && collections.first(cards).paymentTransaction.amount.compareTo(remaining) === 0 : !cards.length);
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

    var storeCreditAmount;
    if (requestData && requestData.storeCreditOrderQuote) {
        var instrument = collections.first(basket.getPaymentInstruments(storeCredit.METHOD));
        if (!instrument) {
            Logger.error('Missing Store Credit payment instrument on basket {0}.', basket.UUID);
            return null;
        }
        storeCreditAmount = instrument.paymentTransaction.amount;
    }
    var total = storeCreditAmount && basket.totalGrossPrice;
    var order = baseHelpers.createOrder(basket);
    if (order && storeCreditAmount && !matchesStoreCreditOrder(order, total, storeCreditAmount)) {
        Logger.error('Created order {0} does not match the accepted Store Credit payment.', order.orderNo);
        failUnplacedOrder(order);
        return null;
    }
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
 * Place the order, debit Store Credit, and record loyalty in one transaction.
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
    var recordLoyalty = preferences && (hasRedemption || preferences.enabled);
    var credit = collections.first(order.getPaymentInstruments(storeCredit.METHOD));
    if (!credit && !recordLoyalty) {
        return baseHelpers.placeOrder(order, fraudDetectionStatus);
    }
    if (order.status.value !== Order.ORDER_STATUS_CREATED) {
        return { error: true };
    }

    try {
        Transaction.wrap(function () {
            if (credit) {
                storeCredit.debit(order, shopper, credit.paymentTransaction);
            }
            if (recordLoyalty) {
                loyalty.recordOrderPoints(order, shopper, preferences, hasRedemption);
            }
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
        Logger.error('Order placement failed for order {0}: {1}', order.orderNo, e.message);
        failUnplacedOrder(order);
        if (credit) {
            getRequestData().checkoutPaymentRefresh = true;
        }
        return { error: true };
    }
};

module.exports = checkoutHelpers;
