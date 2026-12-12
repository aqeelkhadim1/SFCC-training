'use strict';

var Money = require('dw/value/Money');
var Resource = require('dw/web/Resource');
var Site = require('dw/system/Site');
var Transaction = require('dw/system/Transaction');
var storeCredit = require('*/cartridge/scripts/helpers/storeCredit');

var MAX_POINTS = 2147483647;
var EARNING_RATE = 0.1;
var GIFT_WRAP_IDS = ['ORDER_GIFT_WRAP', 'order-gift-wrapping'];
var DISCOUNT_ID = 'LOYALTY_DISCOUNT';

function isPointCount(value) {
    return typeof value === 'number' && value >= 0 && value <= MAX_POINTS && Math.floor(value) === value;
}

function getPreferences() {
    var site = Site.getCurrent();
    var enabled = site.getCustomPreferenceValue('enableLoyaltyProgram');
    var redemptionRate = site.getCustomPreferenceValue('loyaltyPointsRedemptionRate');
    var minimumRedemption = site.getCustomPreferenceValue('minimumLoyaltyPointsRedemption');

    return {
        enabled: enabled === true,
        valid: typeof enabled === 'boolean'
            && isPointCount(redemptionRate) && redemptionRate > 0
            && isPointCount(minimumRedemption) && minimumRedemption > 0,
        redemptionRate: redemptionRate,
        minimumRedemption: minimumRedemption
    };
}

function readHistory(profile) {
    if (!profile || !profile.custom) {
        return { ok: false, reason: 'missing-profile' };
    }

    var custom = profile.custom;
    var rawHistory = custom.loyaltyPointsHistory;
    if (rawHistory != null && typeof rawHistory !== 'string') {
        return { ok: false, reason: 'invalid-history' };
    }
    var entries;
    try {
        entries = JSON.parse(rawHistory || '[]');
    } catch (e) {
        return { ok: false, reason: 'invalid-history' };
    }

    if (!Array.isArray(entries)) {
        return { ok: false, reason: 'invalid-history' };
    }

    var balance = 0;
    var seenOrders = Object.create(null);
    for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        if (!entry || typeof entry.orderId !== 'string' || !entry.orderId.trim()
            || seenOrders[entry.orderId] || !isPointCount(entry.earnedPoints)
            || !isPointCount(entry.usedPoints) || entry.usedPoints > entry.earnedPoints) {
            return { ok: false, reason: 'invalid-history' };
        }
        seenOrders[entry.orderId] = true;
        balance += entry.earnedPoints - entry.usedPoints;
    }

    var storedBalance = custom.loyaltyPointsBalance;
    if (!isPointCount(balance) || balance !== (storedBalance == null ? 0 : storedBalance)) {
        return { ok: false, reason: 'inconsistent-balance' };
    }
    return { ok: true, entries: entries, balance: balance, orderIds: seenOrders };
}

function getNetMerchandise(container) {
    var merchandise = container.getAdjustedMerchandizeTotalNetPrice();
    if (!merchandise.available) {
        return null;
    }
    for (var i = 0; i < GIFT_WRAP_IDS.length; i++) {
        var fee = container.getPriceAdjustmentByPromotionID(GIFT_WRAP_IDS[i]);
        if (fee) {
            var feeAmount = fee.netPrice;
            if (!feeAmount.available) {
                return null;
            }
            merchandise = merchandise.subtract(feeAmount);
        }
    }

    return merchandise;
}

function isLoyaltyCustomer(container, shopper) {
    return Boolean(shopper && shopper.authenticated && shopper.registered && shopper.profile
        && container.customerNo && shopper.profile.customerNo === container.customerNo);
}

function getRedemptionError(container, shopper, preferences) {
    if (!preferences.valid) {
        return 'invalid-preferences';
    }
    if (!preferences.enabled) {
        return 'program-disabled';
    }
    return isLoyaltyCustomer(container, shopper) ? null : 'ineligible-customer';
}

function validateRedemption(points, shopper, eligibleAmount, preferences, history) {
    if (!isPointCount(points) || points === 0) {
        return { ok: false, reason: 'invalid-points' };
    }
    if (points < preferences.minimumRedemption || points % preferences.redemptionRate !== 0) {
        return { ok: false, reason: 'invalid-redemption-increment' };
    }

    var ledger = history || readHistory(shopper.profile);
    if (!ledger.ok) {
        return ledger;
    }
    if (points > ledger.balance) {
        return { ok: false, reason: 'insufficient-points' };
    }
    if (!eligibleAmount || !eligibleAmount.available || eligibleAmount.value <= 0) {
        return { ok: false, reason: 'invalid-eligible-amount' };
    }

    var discount = new Money(points / preferences.redemptionRate, eligibleAmount.currencyCode);
    if (discount.compareTo(eligibleAmount) > 0) {
        return { ok: false, reason: 'discount-exceeds-eligible-amount' };
    }
    return { ok: true, discount: discount };
}

function getRedemptionAdjustments(container) {
    var adjustments = [];
    var iterator = container.getPriceAdjustments().iterator();
    while (iterator.hasNext()) {
        var adjustment = iterator.next();
        if (adjustment.promotionID === DISCOUNT_ID && adjustment.isCustom()) {
            adjustments.push(adjustment);
        }
    }
    return adjustments;
}

function getEligibleRedemptionAmount(container, adjustments) {
    // The adjusted net total includes the wrapping fee and any existing loyalty discount.
    var merchandise = container.getAdjustedMerchandizeTotalNetPrice();
    return (adjustments || getRedemptionAdjustments(container)).reduce(function (amount, adjustment) {
        return amount && adjustment.netPrice.available ? amount.subtract(adjustment.netPrice) : null;
    }, merchandise.available ? merchandise : null);
}

function matchesDiscount(adjustment, discount) {
    var price = adjustment.basePrice;
    return price.available && price.currencyCode === discount.currencyCode && price.value === -discount.value;
}

function removeRedemptionAdjustments(basket, adjustments) {
    (adjustments || getRedemptionAdjustments(basket)).forEach(function (adjustment) {
        basket.removePriceAdjustment(adjustment);
    });
}

/**
 * Check the final gross total after shipping, tax, fees, and discounts.
 * @param {dw.order.LineItemCtnr} container - basket or order
 * @returns {boolean} whether the payable amount is available and zero
 */
function isZeroPayable(container) {
    var total = container.totalGrossPrice;
    return Boolean(total && total.available && total.value === 0);
}

function validateAppliedRedemption(container, points, shopper, preferences, history) {
    var error = getRedemptionError(container, shopper, preferences);
    if (error) {
        return { ok: false, reason: error };
    }
    var adjustments = getRedemptionAdjustments(container);
    if (!points || adjustments.length !== 1) {
        return { ok: false, reason: 'invalid-redemption-adjustment' };
    }
    var eligibleAmount = getEligibleRedemptionAmount(container, adjustments);
    var result = validateRedemption(points, shopper, eligibleAmount, preferences, history);
    if (result.ok && !matchesDiscount(adjustments[0], result.discount)) {
        return { ok: false, reason: 'invalid-redemption-adjustment' };
    }
    return result;
}

/**
 * Read the loyalty controls for a calculated basket.
 * @param {dw.order.Basket} basket - current basket
 * @param {dw.customer.Customer} shopper - current shopper
 * @returns {?Object} checkout loyalty state for an eligible shopper
 */
function getCheckoutState(basket, shopper) {
    var preferences = getPreferences();
    if (getRedemptionError(basket, shopper, preferences)) {
        return null;
    }

    var history = readHistory(shopper.profile);
    var selectedPoints = getRedemptionAdjustments(basket).length === 1 ? basket.custom.loyaltyPointsToRedeem || 0 : 0;
    return {
        availablePoints: history.ok ? history.balance : null,
        selectedPoints: selectedPoints,
        redemptionRate: preferences.redemptionRate,
        minimumRedemption: preferences.minimumRedemption
    };
}

function syncRedemption(basket, shopper) {
    var custom = basket.custom;
    var points = custom.loyaltyPointsToRedeem;
    var adjustments = getRedemptionAdjustments(basket);
    if (!points && !adjustments.length) {
        return;
    }

    var preferences = getPreferences();
    var discount = points && !getRedemptionError(basket, shopper, preferences)
        ? validateRedemption(points, shopper, getEligibleRedemptionAmount(basket, adjustments), preferences).discount : null;
    var adjustment = discount ? adjustments.shift() : null;
    removeRedemptionAdjustments(basket, adjustments);
    if (!discount) {
        custom.loyaltyPointsToRedeem = 0;
        return;
    }

    if (!adjustment) {
        adjustment = basket.createPriceAdjustment(DISCOUNT_ID);
        adjustment.setLineItemText(Resource.msg('label.loyalty.discount', 'loyalty', null));
    }
    adjustment.setPriceValue(-discount.value);
}

function updateRedemption(basket, shopper, action, rawPoints) {
    if (!basket) {
        return 'missing-basket';
    }
    var points = action === 'apply' && typeof rawPoints === 'string' && /^[0-9]+$/.test(rawPoints)
        ? Number(rawPoints) : 0;
    if (action !== 'remove' && !points) {
        return 'invalid-redemption-request';
    }

    var preferences = getPreferences();
    var eligibilityError = getRedemptionError(basket, shopper, preferences);
    if (eligibilityError) {
        return eligibilityError;
    }

    var basketCalculationHelpers = require('*/cartridge/scripts/helpers/basketCalculationHelpers');
    var calculationError;
    try {
        return Transaction.wrap(function () {
            var result = points ? validateRedemption(points, shopper, getEligibleRedemptionAmount(basket), preferences) : null;
            if (result && !result.ok) {
                return result.reason;
            }
            var custom = basket.custom;
            custom.loyaltyPointsToRedeem = points;
            basketCalculationHelpers.calculateTotals(basket);

            var adjustments = getRedemptionAdjustments(basket);
            if (custom.loyaltyPointsToRedeem !== points || adjustments.length !== (points ? 1 : 0)
                || (result && !matchesDiscount(adjustments[0], result.discount))) {
                var credit = points && storeCredit.getPayment(basket, shopper);
                if (credit && !credit.remaining.value) {
                    return 'store-credit-covers-total';
                }
                calculationError = credit ? 'discount-exceeds-store-credit-remainder' : 'redemption-calculation-changed';
                throw new Error('The basket calculation did not apply the requested redemption.');
            }
            return null;
        });
    } catch (e) {
        if (!calculationError) {
            throw e;
        }
        return calculationError;
    }
}

function recordOrderPoints(order, shopper, preferences, hasRedemption) {
    var error = getRedemptionError(order, shopper, preferences);
    if (error) {
        throw new Error('Loyalty is unavailable: ' + error);
    }

    var history = readHistory(shopper.profile);
    if (!history.ok) {
        throw new Error('Loyalty history unavailable: ' + history.reason);
    }
    var orderNo = order.orderNo;
    if (typeof orderNo !== 'string' || !orderNo.trim() || history.orderIds[orderNo]) {
        throw new Error('Loyalty requires a valid, unprocessed order number.');
    }

    var custom = order.custom;
    var redeemedPoints = hasRedemption ? custom.loyaltyPointsRedeemed : 0;
    var discountAmount = 0;
    if (hasRedemption) {
        var redemption = validateAppliedRedemption(order, redeemedPoints, shopper, preferences, history);
        if (!redemption.ok || redemption.discount.value !== custom.loyaltyDiscountAmount) {
            throw new Error('Order redemption no longer valid: ' + (redemption.reason || 'discount-changed'));
        }
        discountAmount = redemption.discount.value;
    }

    var merchandise = getNetMerchandise(order);
    if (!merchandise) {
        throw new Error('Loyalty merchandise total is unavailable.');
    }
    var earnedPoints = Math.max(0, Math.floor(merchandise.decimalValue.multiply(EARNING_RATE).get()));
    var balance = history.balance - redeemedPoints + earnedPoints;
    if (!isPointCount(earnedPoints) || !isPointCount(balance)) {
        throw new Error('Unable to calculate the new loyalty balance.');
    }

    // Spend the oldest points before adding earnings from this order.
    var entries = history.entries;
    var remaining = redeemedPoints;
    for (var i = 0; i < entries.length && remaining > 0; i++) {
        var entry = entries[i];
        var used = Math.min(remaining, entry.earnedPoints - entry.usedPoints);
        entry.usedPoints += used;
        remaining -= used;
    }
    entries.push({ orderId: orderNo, earnedPoints: earnedPoints, usedPoints: 0 });
    var profile = shopper.profile;
    profile.custom.loyaltyPointsHistory = JSON.stringify(entries);
    profile.custom.loyaltyPointsBalance = balance;
    custom.loyaltyPointsEarned = earnedPoints;
    custom.loyaltyPointsRedeemed = redeemedPoints;
    custom.loyaltyDiscountAmount = discountAmount;
}

module.exports = {
    isZeroPayable: isZeroPayable,
    getPreferences: getPreferences,
    isLoyaltyCustomer: isLoyaltyCustomer,
    getCheckoutState: getCheckoutState,
    validateAppliedRedemption: validateAppliedRedemption,
    getRedemptionAdjustments: getRedemptionAdjustments,
    removeRedemptionAdjustments: removeRedemptionAdjustments,
    syncRedemption: syncRedemption,
    updateRedemption: updateRedemption,
    recordOrderPoints: recordOrderPoints
};
