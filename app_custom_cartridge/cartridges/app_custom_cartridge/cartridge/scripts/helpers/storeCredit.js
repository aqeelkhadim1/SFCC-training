'use strict';

var Logger = require('dw/system/Logger');
var Money = require('dw/value/Money');
var PaymentInstrument = require('dw/order/PaymentInstrument');
var PaymentMgr = require('dw/order/PaymentMgr');
var Site = require('dw/system/Site');
var Transaction = require('dw/system/Transaction');
var collections = require('*/cartridge/scripts/util/collections');

var METHOD = 'STORE_CREDIT';
var PROCESSOR = 'STORE_CREDIT_PROCESSOR';
var CARD = PaymentInstrument.METHOD_CREDIT_CARD;

/**
 * Find the signed-in customer's Profile for a basket or order they own.
 * @param {dw.order.LineItemCtnr} container - Basket or order
 * @param {dw.customer.Customer} shopper - Current customer
 * @returns {?dw.customer.Profile} Matching Profile
 */
function getPaymentProfile(container, shopper) {
    var profile = shopper && shopper.authenticated && shopper.profile;
    return profile && profile.customerNo === container.customerNo ? profile : null;
}

/**
 * Read the balance available in the basket's currency.
 * @param {dw.order.Basket} basket - Current basket
 * @param {dw.customer.Customer} shopper - Current customer
 * @returns {number} Store Credit balance
 */
function getBalance(basket, shopper) {
    var profile = getPaymentProfile(basket, shopper);
    return profile && basket.currencyCode === Site.current.defaultCurrency ? profile.custom.storeCreditBalance || 0 : 0;
}

/**
 * Allocate Store Credit against the final basket total, in the Profile balance's currency.
 * @param {dw.order.Basket} basket - Calculated basket
 * @param {dw.customer.Customer} shopper - Current customer
 * @returns {?Object} Store Credit amount and card remainder as Money
 */
function getPayment(basket, shopper) {
    var balance = getBalance(basket, shopper);
    var total = basket.totalGrossPrice;
    if (!(balance > 0) || !total.available || total.value <= 0 || total.currencyCode !== Site.current.defaultCurrency) {
        return null;
    }

    // Leave baskets with other tenders on their existing payment flow.
    if (collections.find(basket.paymentInstruments, function (instrument) {
        return instrument.paymentMethod !== CARD && instrument.paymentMethod !== METHOD;
    })) {
        return null;
    }

    var amount = new Money(Math.min(balance, total.value), total.currencyCode);
    if (amount.value <= 0) {
        return null;
    }

    var address = basket.billingAddress;
    var country = address && address.countryCode && address.countryCode.value;
    var method = collections.find(PaymentMgr.getApplicablePaymentMethods(shopper, country, amount.value), function (option) {
        return option.ID === METHOD;
    });
    return method && method.paymentProcessor && method.paymentProcessor.ID === PROCESSOR
        ? { amount: amount, remaining: total.subtract(amount), balance: balance } : null;
}

/**
 * Debit the authorized instrument inside the transaction that places its order.
 * @param {dw.order.Order} order - Order being placed
 * @param {dw.customer.Customer} shopper - Current customer
 * @param {dw.order.PaymentTransaction} payment - Authorized Store Credit transaction
 */
function debit(order, shopper, payment) {
    var profile = getPaymentProfile(order, shopper);
    var amount = payment.amount;
    if (!profile || payment.transactionID !== order.orderNo || !payment.paymentProcessor || payment.paymentProcessor.ID !== PROCESSOR
        || !amount.available || amount.value <= 0
        || amount.currencyCode !== order.currencyCode || amount.currencyCode !== Site.current.defaultCurrency) {
        throw new Error('Invalid Store Credit payment.');
    }

    var balance = new Money(profile.custom.storeCreditBalance || 0, amount.currencyCode);
    var remaining = balance.subtract(amount);
    if (remaining.value < 0) {
        throw new Error('Insufficient Store Credit at order placement.');
    }

    profile.custom.storeCreditBalance = remaining.value;
}

/**
 * Replaces an authenticated customer's balance with the mock service's amount.
 * @param {dw.customer.Customer} customer - Customer authenticated by SFRA
 */
function refreshBalance(customer) {
    var profile = customer && customer.authenticated && customer.profile;
    if (!profile) {
        return;
    }

    try {
        var storeCreditService = require('*/cartridge/scripts/services/storeCreditService');
        var result = storeCreditService.call();
        if (!result.ok) {
            Logger.warn('Store Credit balance refresh failed ({0}, {1}).', result.status, result.unavailableReason);
            return;
        }

        var custom = profile.custom;
        Transaction.wrap(function () {
            custom.storeCreditBalance = result.object.amount;
        });
    } catch (e) {
        Logger.error('Store Credit balance refresh failed: {0}', e.message);
    }
}

module.exports = {
    METHOD: METHOD,
    PROCESSOR: PROCESSOR,
    getBalance: getBalance,
    getPayment: getPayment,
    debit: debit,
    refreshBalance: refreshBalance
};
