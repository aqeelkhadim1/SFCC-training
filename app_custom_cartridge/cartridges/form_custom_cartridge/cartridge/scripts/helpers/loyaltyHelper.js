/* eslint-disable */
// @ts-nocheck
'use strict';

var Site = require('dw/system/Site');
var Transaction = require('dw/system/Transaction');
var Resource = require('dw/web/Resource');
var Money = require('dw/value/Money');
var formatMoney = require('dw/util/StringUtils').formatMoney;
var Logger = require('dw/system/Logger').getLogger('loyalty', 'helper');
var loyaltyService = require('*/cartridge/scripts/services/loyaltyService');

var LOYALTY_PROMO_ID = 'loyalty-points-discount';
var GIFT_WRAP_PROMO_IDS = ['order-gift-wrapping', 'ORDER_GIFT_WRAP'];
var DEFAULT_POINT_VALUE = 1;
var DEFAULT_INITIAL_BALANCE = 50;
var EARN_DOLLARS_PER_POINT = 10; // Earn 1 point per $10 paid (10%)

function getCurrencyCode(container) {
    return (container && container.currencyCode) || session.getCurrency().getCurrencyCode();
}

/**
 * Reads loyalty point dollar conversion rate from SitePreferences (defaults to $1/point).
 * @returns {number}
 */
function getPointValue() {
    var raw = Site.getCurrent().getCustomPreferenceValue('loyaltyPointValue');
    var parsed = raw !== null && raw !== undefined ? Number(raw) : NaN;
    return isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_POINT_VALUE;
}

/**
 * Verifies the customer is logged in and registered (loyalty is registered-only).
 * @param {dw.customer.Customer} customerObj - SFCC customer object
 * @returns {boolean}
 */
function isRegisteredCustomer(customerObj) {
    return Boolean(
        customerObj
        && customerObj.authenticated
        && customerObj.registered
        && customerObj.profile
    );
}

/**
 * Reads customer's loyalty balance from Profile, seeding default starter balance (50) if unset.
 * @param {dw.customer.Customer} customerObj - Registered SFCC customer
 * @returns {number}
 */
function getStoredBalance(customerObj) {
    if (!isRegisteredCustomer(customerObj)) {
        return 0;
    }
    var raw = customerObj.profile.custom.loyaltyPointsBalance;
    if (raw === null || raw === undefined) {
        Transaction.wrap(function () {
            customerObj.profile.custom.loyaltyPointsBalance = DEFAULT_INITIAL_BALANCE;
        });
        return DEFAULT_INITIAL_BALANCE;
    }
    var num = Number(raw);
    return isFinite(num) && num >= 0 ? Math.floor(num) : 0;
}

/**
 * Fetches loyalty points balance via the mocked loyalty.service.
 * @param {dw.customer.Customer} customerObj - Registered SFCC customer
 * @returns {Object} { error, balance, pointValue }
 */
function fetchLoyaltyBalance(customerObj) {
    var pointValue = getPointValue();
    if (!isRegisteredCustomer(customerObj)) {
        return { error: true, balance: 0, pointValue: pointValue };
    }

    var currentBalance = getStoredBalance(customerObj);
    var result = loyaltyService.getService().call({
        action: 'getBalance',
        customerNo: customerObj.profile.customerNo,
        currentBalance: currentBalance,
        pointValue: pointValue
    });

    if (result && result.ok && result.object && result.object.ok) {
        return {
            error: false,
            balance: Number(result.object.balance) || 0,
            pointValue: Number(result.object.pointValue) || pointValue
        };
    }

    Logger.error('Loyalty getBalance failed: {0}', result ? result.errorMessage : 'no result');
    return { error: true, balance: currentBalance, pointValue: pointValue };
}

/**
 * Retrieves the order-level loyalty PriceAdjustment from a Basket or Order.
 * @param {dw.order.LineItemCtnr} container - Basket or Order
 * @returns {dw.order.PriceAdjustment|null}
 */
function getLoyaltyPriceAdjustment(container) {
    if (!container || typeof container.getPriceAdjustmentByPromotionID !== 'function') {
        return null;
    }
    return container.getPriceAdjustmentByPromotionID(LOYALTY_PROMO_ID);
}

/**
 * Returns applied loyalty discount as a positive Money object (for totals display).
 * @param {dw.order.LineItemCtnr} container - Basket or Order
 * @returns {dw.value.Money|null}
 */
function getLoyaltyDiscountMoney(container) {
    var pa = getLoyaltyPriceAdjustment(container);
    if (!pa) {
        return null;
    }
    var rawMoney = pa.price && pa.price.available ? pa.price : pa.basePrice;
    if (!rawMoney || !rawMoney.available || rawMoney.value === 0) {
        return null;
    }
    return new Money(Math.abs(rawMoney.value), rawMoney.currencyCode || getCurrencyCode(container));
}

/**
 * Returns any positive order-level Gift Wrapping fee so it is excluded from loyalty eligibility/earning.
 * @param {dw.order.LineItemCtnr} container - Basket or Order
 * @returns {number}
 */
function getGiftWrapAmount(container) {
    if (!container || typeof container.getPriceAdjustmentByPromotionID !== 'function') {
        return 0;
    }
    for (var i = 0; i < GIFT_WRAP_PROMO_IDS.length; i++) {
        var pa = container.getPriceAdjustmentByPromotionID(GIFT_WRAP_PROMO_IDS[i]);
        if (pa && pa.price && pa.price.available && pa.price.value > 0) {
            return pa.price.value;
        }
    }
    return 0;
}

/**
 * Computes merchandise total excluding loyalty PriceAdjustment and Gift Wrapping fee.
 * @param {dw.order.Basket} basket - Current basket
 * @returns {number}
 */
function getMerchandiseTotalBeforeLoyalty(basket) {
    if (!basket) {
        return 0;
    }
    var merchMoney = basket.getAdjustedMerchandizeTotalPrice(true);
    var merchVal = merchMoney && merchMoney.available ? merchMoney.value : 0;
    var existingPa = getLoyaltyPriceAdjustment(basket);
    if (existingPa && existingPa.price && existingPa.price.available) {
        merchVal -= existingPa.price.value;
    }
    merchVal -= getGiftWrapAmount(basket);
    return Math.max(0, merchVal);
}

/**
 * Computes maximum whole loyalty points redeemable for the current basket.
 * @param {dw.order.Basket} basket - Current basket
 * @param {number} balance - Customer's available points
 * @returns {number}
 */
function getMaxRedeemablePoints(basket, balance) {
    var pointValue = getPointValue();
    var merchBeforeLoyalty = getMerchandiseTotalBeforeLoyalty(basket);
    var maxByOrder = Math.floor(merchBeforeLoyalty / pointValue);
    return Math.max(0, Math.min(Math.floor(balance || 0), maxByOrder));
}

/**
 * Computes whole loyalty points earned on actual paid merchandise total excluding Gift Wrapping (1 pt per $10 paid).
 * @param {dw.order.LineItemCtnr} container - Placed Order (or Basket preview)
 * @returns {number}
 */
function calculateEarnedPoints(container) {
    if (!container) {
        return 0;
    }
    var paidMoney = container.getAdjustedMerchandizeTotalPrice(true);
    var paidAmount = paidMoney && paidMoney.available ? paidMoney.value - getGiftWrapAmount(container) : 0;
    return Math.floor(Math.max(0, paidAmount) / EARN_DOLLARS_PER_POINT);
}

/**
 * Removes any existing loyalty PriceAdjustment and resets basket loyalty custom attributes.
 * @param {dw.order.Basket} basket - Current basket
 */
function clearLoyalty(basket) {
    if (!basket) {
        return;
    }
    var existing = getLoyaltyPriceAdjustment(basket);
    if (existing) {
        basket.removePriceAdjustment(existing);
    }
    basket.custom.loyaltyPointsUsed = 0;
    basket.custom.loyaltyDiscountAmount = 0;
}

/**
 * Idempotently syncs the negative order-level Loyalty PriceAdjustment inside calculateTax.
 * @param {dw.order.Basket} basket - Current basket
 * @returns {number} Applied positive dollar discount amount
 */
function syncLoyaltyPriceAdjustment(basket) {
    if (!basket) {
        return 0;
    }

    var existing = getLoyaltyPriceAdjustment(basket);
    if (existing) {
        basket.removePriceAdjustment(existing);
    }

    var hasProducts = basket.productLineItems && !basket.productLineItems.empty;
    var requestedPoints = Number(basket.custom.loyaltyPointsUsed) || 0;
    if (!hasProducts || requestedPoints <= 0 || !isRegisteredCustomer(basket.customer)) {
        basket.custom.loyaltyPointsUsed = 0;
        basket.custom.loyaltyDiscountAmount = 0;
        return 0;
    }

    var balance = getStoredBalance(basket.customer);
    var pointValue = getPointValue();
    var merchMoney = basket.getAdjustedMerchandizeTotalPrice(true);
    var merchTotal = (merchMoney && merchMoney.available ? merchMoney.value : 0) - getGiftWrapAmount(basket);
    var appliedPoints = Math.min(Math.floor(requestedPoints), balance, Math.floor(Math.max(0, merchTotal) / pointValue));

    if (appliedPoints <= 0) {
        basket.custom.loyaltyPointsUsed = 0;
        basket.custom.loyaltyDiscountAmount = 0;
        return 0;
    }

    var discountAmount = Number((appliedPoints * pointValue).toFixed(2));
    var pa = basket.createPriceAdjustment(LOYALTY_PROMO_ID);
    pa.setManual(true);
    pa.setLineItemText(Resource.msgf('label.loyalty.discount.line', 'loyalty', null, appliedPoints));
    pa.setPriceValue(-discountAmount);

    basket.custom.loyaltyPointsUsed = appliedPoints;
    basket.custom.loyaltyDiscountAmount = discountAmount;
    return discountAmount;
}

/**
 * Validates and applies loyalty points on the current basket, recalculating totals & payment.
 * @param {dw.order.Basket} basket - Current basket
 * @param {dw.customer.Customer} customerObj - Current customer
 * @param {number|string} rawPoints - Requested points from UI
 * @param {Object} basketCalculationHelpers - Basket calculation helper module
 * @param {Object} COHelpers - Checkout helper module
 * @returns {Object} { error, message }
 */
function applyLoyaltyPoints(basket, customerObj, rawPoints, basketCalculationHelpers, COHelpers) {
    if (!isRegisteredCustomer(customerObj)) {
        return { error: true, message: Resource.msg('error.loyalty.not.registered', 'loyalty', null) };
    }
    if (!basket || !basket.productLineItems || basket.productLineItems.empty) {
        return { error: true, message: Resource.msg('error.loyalty.empty.cart', 'loyalty', null) };
    }

    var parsedPoints = Number(rawPoints);
    if (!isFinite(parsedPoints) || parsedPoints <= 0 || Math.floor(parsedPoints) !== parsedPoints) {
        return { error: true, message: Resource.msg('error.loyalty.invalid.points', 'loyalty', null) };
    }

    var balanceInfo = fetchLoyaltyBalance(customerObj);
    if (balanceInfo.error) {
        return { error: true, message: Resource.msg('error.loyalty.service.unavailable', 'loyalty', null) };
    }
    if (parsedPoints > balanceInfo.balance) {
        return {
            error: true,
            message: Resource.msgf('error.loyalty.insufficient.balance', 'loyalty', null, balanceInfo.balance)
        };
    }

    var maxRedeemable = getMaxRedeemablePoints(basket, balanceInfo.balance);
    if (parsedPoints > maxRedeemable) {
        return {
            error: true,
            message: Resource.msgf('error.loyalty.exceeds.order.total', 'loyalty', null, maxRedeemable)
        };
    }

    Transaction.wrap(function () {
        basket.custom.loyaltyPointsUsed = parsedPoints;
        basketCalculationHelpers.calculateTotals(basket);
    });
    COHelpers.calculatePaymentTransaction(basket);

    return { error: false };
}

/**
 * Removes applied loyalty points from the current basket and recalculates totals & payment.
 * @param {dw.order.Basket} basket - Current basket
 * @param {Object} basketCalculationHelpers - Basket calculation helper module
 * @param {Object} COHelpers - Checkout helper module
 */
function removeLoyaltyPoints(basket, basketCalculationHelpers, COHelpers) {
    if (!basket) {
        return;
    }
    Transaction.wrap(function () {
        clearLoyalty(basket);
        basketCalculationHelpers.calculateTotals(basket);
    });
    COHelpers.calculatePaymentTransaction(basket);
}

/**
 * Finalizes post-order loyalty operations (redeem used points, then earn new points on paid total).
 * @param {dw.order.Order} order - Placed SFCC Order
 * @param {dw.customer.Customer} customerObj - Registered SFCC customer
 * @returns {Object} Summary of redemption and earn operations
 */
function finalizeOrderLoyalty(order, customerObj) {
    if (!order || !isRegisteredCustomer(customerObj)) {
        return { skipped: true };
    }

    var svc = loyaltyService.getService();
    var summary = {
        error: false,
        redeemedPoints: 0,
        earnedPoints: 0,
        transactionId: order.custom.loyaltyTransactionId || null,
        earnTransactionId: null,
        remainingBalance: getStoredBalance(customerObj)
    };

    // 1. Deduct redeemed points if any were applied on this order.
    var pointsUsed = Number(order.custom.loyaltyPointsUsed) || 0;
    if (pointsUsed > 0 && !order.custom.loyaltyTransactionId) {
        var redeemResult = svc.call({
            action: 'redeemPoints',
            customerNo: customerObj.profile.customerNo,
            orderNo: order.orderNo,
            pointsToRedeem: pointsUsed,
            discountAmount: Number(order.custom.loyaltyDiscountAmount) || 0,
            currentBalance: summary.remainingBalance,
            pointValue: getPointValue()
        });

        if (redeemResult && redeemResult.ok && redeemResult.object && redeemResult.object.ok) {
            summary.redeemedPoints = pointsUsed;
            summary.transactionId = redeemResult.object.transactionId;
            summary.remainingBalance = redeemResult.object.remainingBalance;

            Transaction.wrap(function () {
                customerObj.profile.custom.loyaltyPointsBalance = summary.remainingBalance;
                order.custom.loyaltyTransactionId = summary.transactionId;
            });
        } else {
            summary.error = true;
            Logger.error('Loyalty redeemPoints failed for order {0}', order.orderNo);
        }
    }

    // 2. Award points on the net paid merchandise amount (1 pt per $10 paid).
    var earnedPoints = calculateEarnedPoints(order);
    var alreadyEarned = 'loyaltyPointsEarned' in order.custom && order.custom.loyaltyPointsEarned > 0;
    if (earnedPoints > 0 && !alreadyEarned) {
        var earnResult = svc.call({
            action: 'earnPoints',
            customerNo: customerObj.profile.customerNo,
            orderNo: order.orderNo,
            earnedPoints: earnedPoints,
            currentBalance: summary.remainingBalance
        });

        if (earnResult && earnResult.ok && earnResult.object && earnResult.object.ok) {
            summary.earnedPoints = earnedPoints;
            summary.earnTransactionId = earnResult.object.transactionId;
            summary.remainingBalance = earnResult.object.newBalance;

            Transaction.wrap(function () {
                customerObj.profile.custom.loyaltyPointsBalance = summary.remainingBalance;
                if ('loyaltyPointsEarned' in order.custom) {
                    order.custom.loyaltyPointsEarned = earnedPoints;
                }
                if (!order.custom.loyaltyTransactionId) {
                    order.custom.loyaltyTransactionId = summary.earnTransactionId;
                }
            });
        } else {
            Logger.error('Loyalty earnPoints failed for order {0}', order.orderNo);
        }
    }

    return summary;
}

/**
 * Builds Loyalty UI state object for Checkout rendering and AJAX responses.
 * @param {dw.order.Basket} basket - Current basket
 * @param {dw.customer.Customer} customerObj - Current customer
 * @param {boolean} [skipServiceCall] - When true, reads Profile balance directly
 * @returns {Object}
 */
function getCheckoutLoyaltyData(basket, customerObj, skipServiceCall) {
    if (!isRegisteredCustomer(customerObj)) {
        return { eligible: false };
    }

    var pointValue = getPointValue();
    var balance = skipServiceCall ? getStoredBalance(customerObj) : fetchLoyaltyBalance(customerObj).balance;
    var pointsUsed = basket && basket.custom ? (Number(basket.custom.loyaltyPointsUsed) || 0) : 0;
    var discountMoney = getLoyaltyDiscountMoney(basket);
    var discountAmount = discountMoney ? discountMoney.value : 0;
    var currency = getCurrencyCode(basket);

    return {
        eligible: true,
        balance: balance,
        pointValue: pointValue,
        formattedPointValue: formatMoney(new Money(pointValue, currency)),
        pointsUsed: pointsUsed,
        applied: pointsUsed > 0 && discountAmount > 0,
        discountAmount: discountAmount,
        formattedDiscount: formatMoney(new Money(discountAmount, currency)),
        maxRedeemablePoints: getMaxRedeemablePoints(basket, balance)
    };
}

module.exports = {
    LOYALTY_PROMO_ID: LOYALTY_PROMO_ID,
    getPointValue: getPointValue,
    isRegisteredCustomer: isRegisteredCustomer,
    fetchLoyaltyBalance: fetchLoyaltyBalance,
    getLoyaltyPriceAdjustment: getLoyaltyPriceAdjustment,
    getLoyaltyDiscountMoney: getLoyaltyDiscountMoney,
    calculateEarnedPoints: calculateEarnedPoints,
    syncLoyaltyPriceAdjustment: syncLoyaltyPriceAdjustment,
    applyLoyaltyPoints: applyLoyaltyPoints,
    removeLoyaltyPoints: removeLoyaltyPoints,
    finalizeOrderLoyalty: finalizeOrderLoyalty,
    getCheckoutLoyaltyData: getCheckoutLoyaltyData
};
