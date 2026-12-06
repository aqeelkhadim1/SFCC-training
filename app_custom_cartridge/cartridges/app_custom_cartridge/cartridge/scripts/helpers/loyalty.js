'use strict';

var Money = require('dw/value/Money');
var Resource = require('dw/web/Resource');
var Site = require('dw/system/Site');
var System = require('dw/system/System');
var Transaction = require('dw/system/Transaction');

var MAX_POINTS = 2147483647;
var GIFT_WRAP_IDS = ['ORDER_GIFT_WRAP', 'order-gift-wrapping'];
var DISCOUNT_ID = 'LOYALTY_DISCOUNT';
var SELECTION_ATTRIBUTE = 'loyaltyPointsToRedeem';

/**
 * Check the range of a B2C Commerce Integer points attribute.
 * @param {number} value - points value
 * @returns {boolean} whether the value is a nonnegative integer in range
 */
function isPointCount(value) {
    return typeof value === 'number' && value >= 0 && value <= MAX_POINTS && Math.floor(value) === value;
}

/**
 * Read and validate the site's loyalty settings.
 * @returns {Object} enabled flag, rates, minimum redemption, and configuration validity
 */
function getPreferences() {
    var site = Site.getCurrent();
    var enabled = site.getCustomPreferenceValue('enableLoyaltyProgram');
    var earningRate = site.getCustomPreferenceValue('loyaltyPointsEarningRate');
    var redemptionRate = site.getCustomPreferenceValue('loyaltyPointsRedemptionRate');
    var minimumRedemption = site.getCustomPreferenceValue('minimumLoyaltyPointsRedemption');

    return {
        enabled: enabled === true,
        valid: typeof enabled === 'boolean'
            && typeof earningRate === 'number' && earningRate > 0 && earningRate < Infinity
            && isPointCount(redemptionRate) && redemptionRate > 0
            && isPointCount(minimumRedemption) && minimumRedemption > 0,
        earningRate: earningRate,
        redemptionRate: redemptionRate,
        minimumRedemption: minimumRedemption
    };
}

/**
 * Read the ledger and check that it agrees with the stored balance.
 * @param {dw.customer.Profile} profile - customer profile
 * @returns {Object} success with entries and balance, or a failure reason
 */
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

/**
 * Read discounted merchandise excluding tax, shipping, and wrapping fees.
 * @param {dw.order.LineItemCtnr} container - calculated basket or order
 * @returns {?dw.value.Money} eligible net merchandise or null when unavailable
 */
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

/**
 * Calculate whole points on discounted net merchandise, excluding wrapping fees.
 * @param {dw.order.Order} order - order with calculated totals and adjustment tax
 * @param {Object} preferences - loyalty settings from getPreferences
 * @returns {?number} earned points, or null for unusable totals or configuration
 */
function calculateEarnedPoints(order, preferences) {
    if (!preferences.valid || !order) {
        return null;
    }
    if (!preferences.enabled) {
        return 0;
    }

    var merchandise = getNetMerchandise(order);
    if (!merchandise) {
        return null;
    }
    var earnedPoints = Math.max(0, Math.floor(merchandise.decimalValue.multiply(preferences.earningRate).get()));
    return isPointCount(earnedPoints) ? earnedPoints : null;
}

/**
 * Check program configuration and identify an eligible shopper.
 * @param {dw.customer.Customer} customer - current native storefront customer
 * @param {Object} preferences - loyalty settings from getPreferences
 * @returns {?string} reason eligibility failed, or null on success
 */
function getEligibilityError(customer, preferences) {
    if (!preferences.valid) {
        return 'invalid-preferences';
    }
    if (!preferences.enabled) {
        return 'program-disabled';
    }
    return customer && customer.authenticated && customer.registered && customer.profile
        ? null : 'ineligible-customer';
}

/**
 * Validate a shopper's requested redemption against the ledger and applicable merchandise.
 * @param {number} points - requested whole points, where zero clears redemption
 * @param {dw.customer.Customer} customer - authenticated basket owner, verified by the caller
 * @param {dw.value.Money} eligibleAmount - server-calculated cap before this loyalty discount
 * @param {Object} preferences - loyalty settings from getPreferences
 * @param {Object} [history] - validated history when already loaded during order placement
 * @returns {Object} accepted points and discount, or a failure reason
 */
function validateRedemption(points, customer, eligibleAmount, preferences, history) {
    if (!isPointCount(points)) {
        return { ok: false, reason: 'invalid-points' };
    }
    if (points === 0) {
        return { ok: true, points: 0, discount: null };
    }
    if (points < preferences.minimumRedemption || points % preferences.redemptionRate !== 0) {
        return { ok: false, reason: 'invalid-redemption-increment' };
    }

    var ledger = history || readHistory(customer.profile);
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
    return { ok: true, points: points, discount: discount };
}

/**
 * Find the custom loyalty adjustments before changing the basket collection.
 * @param {dw.order.LineItemCtnr} container - current basket or order
 * @returns {Array} matching adjustments
 */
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

/**
 * Get the merchandise cap before the existing loyalty discount.
 * @param {dw.order.LineItemCtnr} basket - calculated basket or order
 * @returns {?dw.value.Money} tax-exclusive merchandise or null when unavailable
 */
function getEligibleMerchandiseAmount(basket) {
    var merchandise = getNetMerchandise(basket);
    return getRedemptionAdjustments(basket).reduce(function (amount, adjustment) {
        return amount && adjustment.netPrice.available ? amount.subtract(adjustment.netPrice) : null;
    }, merchandise);
}

/**
 * Remove loyalty discounts from the basket before evaluating promotions.
 * @param {dw.order.Basket} basket - current basket
 */
function removeRedemptionAdjustments(basket) {
    getRedemptionAdjustments(basket).forEach(function (adjustment) {
        basket.removePriceAdjustment(adjustment);
    });
}

function hasSelectionAttribute(basket) {
    return Boolean(basket.describe().getCustomAttributeDefinition(SELECTION_ATTRIBUTE));
}

function getSelectedPoints(basket) {
    return hasSelectionAttribute(basket) ? basket.custom.loyaltyPointsToRedeem || 0 : 0;
}

/**
 * Check basket ownership and gate the unfinished redemption flow to development instances.
 * @param {dw.order.Basket} basket - current basket
 * @param {dw.customer.Customer} shopper - current storefront customer
 * @param {Object} preferences - site loyalty preferences
 * @returns {?string} rejection reason, or null on success
 */
function getRedemptionError(basket, shopper, preferences) {
    if (System.getInstanceType() !== System.DEVELOPMENT_SYSTEM) {
        return 'redemption-preview-unavailable';
    }
    var eligibilityError = getEligibilityError(shopper, preferences);
    if (eligibilityError) {
        return eligibilityError;
    }
    return basket.customerNo && shopper.profile.customerNo === basket.customerNo ? null : 'ineligible-customer';
}

/**
 * Read the current redemption state for checkout rendering.
 * @param {dw.order.Basket} basket - current storefront basket
 * @param {dw.customer.Customer} shopper - current storefront customer
 * @returns {?Object} display state for an eligible shopper
 */
function getCheckoutState(basket, shopper) {
    var preferences = getPreferences();
    if (getRedemptionError(basket, shopper, preferences) || !hasSelectionAttribute(basket)) {
        return null;
    }

    var history = readHistory(shopper.profile);
    var adjustments = getRedemptionAdjustments(basket);
    var adjustment = adjustments.length === 1 ? adjustments[0] : null;
    return {
        availablePoints: history.ok ? history.balance : null,
        selectedPoints: adjustment ? basket.custom.loyaltyPointsToRedeem || 0 : 0,
        discount: adjustment ? adjustment.basePrice : null,
        redemptionRate: preferences.redemptionRate,
        minimumRedemption: preferences.minimumRedemption
    };
}

/**
 * Validate selected points and their actual discount on a calculated basket or order.
 * @param {dw.order.LineItemCtnr} container - calculated basket or order
 * @param {number} points - selected points stored on the container
 * @param {dw.customer.Customer} shopper - current storefront customer
 * @param {Object} preferences - site loyalty preferences
 * @param {Object} [history] - validated history when already loaded during order placement
 * @returns {Object} validated redemption or rejection reason
 */
function validateAppliedRedemption(container, points, shopper, preferences, history) {
    var error = getRedemptionError(container, shopper, preferences);
    if (error) {
        return { ok: false, reason: error };
    }
    var adjustments = getRedemptionAdjustments(container);
    if (!points || adjustments.length !== 1) {
        return { ok: false, reason: 'invalid-redemption-adjustment' };
    }
    var result = validateRedemption(points, shopper, getEligibleMerchandiseAmount(container), preferences, history);
    if (!result.ok) {
        return result;
    }
    var price = adjustments[0].basePrice;
    if (!price.available || price.currencyCode !== result.discount.currencyCode
        || price.value !== -result.discount.value) {
        return { ok: false, reason: 'invalid-redemption-adjustment' };
    }
    return result;
}

/**
 * Revalidate the basket selection after promotions and synchronize one custom discount.
 * @param {dw.order.Basket} basket - basket in a calculation transaction
 * @param {dw.customer.Customer} shopper - current storefront customer
 */
function syncRedemption(basket, shopper) {
    var custom = basket.custom;
    var points = getSelectedPoints(basket);
    var adjustments = getRedemptionAdjustments(basket);
    if (!points && !adjustments.length) {
        return;
    }

    var preferences = getPreferences();
    var result = points && !getRedemptionError(basket, shopper, preferences)
        ? validateRedemption(points, shopper, getEligibleMerchandiseAmount(basket), preferences) : null;
    if (!result || !result.ok) {
        removeRedemptionAdjustments(basket);
        if (points) {
            custom.loyaltyPointsToRedeem = 0;
        }
        return;
    }

    var adjustment = adjustments.shift();
    adjustments.forEach(function (duplicate) {
        basket.removePriceAdjustment(duplicate);
    });
    if (!adjustment) {
        adjustment = basket.createPriceAdjustment(DISCOUNT_ID);
        adjustment.setLineItemText(Resource.msg('label.loyalty.discount', 'loyalty', null));
    }
    adjustment.setPriceValue(-result.discount.value);
}

/**
 * Apply or remove a preview selection and recalculate without changing the profile.
 * @param {dw.order.Basket} basket - current basket
 * @param {dw.customer.Customer} shopper - current storefront customer
 * @param {string} action - apply or remove
 * @param {string} rawPoints - whole points from the form for apply
 * @returns {Object} success or a rejection reason
 */
function updateRedemption(basket, shopper, action, rawPoints) {
    if (!basket) {
        return { ok: false, reason: 'missing-basket' };
    }
    var points = 0;
    if (action === 'apply' && typeof rawPoints === 'string' && /^[0-9]+$/.test(rawPoints)) {
        points = Number(rawPoints);
    }
    if (action !== 'remove' && (action !== 'apply' || points === 0)) {
        return { ok: false, reason: 'invalid-redemption-request' };
    }

    var preferences = getPreferences();
    var eligibilityError = getRedemptionError(basket, shopper, preferences);
    if (eligibilityError) {
        return { ok: false, reason: eligibilityError };
    }
    if (!hasSelectionAttribute(basket)) {
        return { ok: false, reason: 'redemption-preview-unavailable' };
    }

    var basketCalculationHelpers = require('*/cartridge/scripts/helpers/basketCalculationHelpers');
    var calculationMismatch = false;
    try {
        return Transaction.wrap(function () {
            var result = validateRedemption(points, shopper, points ? getEligibleMerchandiseAmount(basket) : null, preferences);
            if (!result.ok) {
                return result;
            }
            var custom = basket.custom;
            custom.loyaltyPointsToRedeem = points;
            basketCalculationHelpers.calculateTotals(basket);

            var adjustments = getRedemptionAdjustments(basket);
            var adjustment = adjustments[0];
            if (custom.loyaltyPointsToRedeem !== points || adjustments.length !== (points ? 1 : 0)
                || (adjustment && adjustment.basePrice.value !== -result.discount.value)) {
                calculationMismatch = true;
                throw new Error('The basket calculation did not apply the requested redemption.');
            }
            return { ok: true };
        });
    } catch (e) {
        if (!calculationMismatch) {
            throw e;
        }
        return { ok: false, reason: 'redemption-calculation-changed' };
    }
}

/**
 * Record earnings and redemption in the same transaction as order placement.
 * @param {dw.order.Order} order - order being placed
 * @param {dw.customer.Customer} shopper - current storefront customer
 * @param {Object} preferences - site loyalty preferences
 * @param {boolean} hasRedemption - whether the order carries redemption data
 */
function recordOrderPoints(order, shopper, preferences, hasRedemption) {
    var error = getEligibilityError(shopper, preferences);
    if (error || shopper.profile.customerNo !== order.customerNo) {
        throw new Error('Loyalty is unavailable: ' + (error || 'ineligible-customer'));
    }

    var history = readHistory(shopper.profile);
    if (!history.ok) {
        throw new Error('Loyalty history unavailable: ' + history.reason);
    }
    var orderNo = order.orderNo;
    if (typeof orderNo !== 'string' || !orderNo.trim() || history.orderIds[orderNo]) {
        throw new Error('Order already recorded in loyalty history.');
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

    var earnedPoints = calculateEarnedPoints(order, preferences);
    var balance = history.balance - redeemedPoints + earnedPoints;
    if (earnedPoints === null || !isPointCount(balance)) {
        throw new Error('Unable to calculate the new loyalty balance.');
    }

    // Spend oldest earnings first, before adding the new order's earnings.
    var entries = history.entries;
    var remaining = redeemedPoints;
    for (var i = 0; i < entries.length && remaining > 0; i++) {
        var entry = entries[i];
        var used = Math.min(remaining, entry.earnedPoints - entry.usedPoints);
        entry.usedPoints += used;
        remaining -= used;
    }
    entries.push({ orderId: orderNo, earnedPoints: earnedPoints, usedPoints: 0 });
    var profileCustom = shopper.profile.custom;
    profileCustom.loyaltyPointsHistory = JSON.stringify(entries);
    profileCustom.loyaltyPointsBalance = balance;
    custom.loyaltyPointsEarned = earnedPoints;
    custom.loyaltyPointsRedeemed = redeemedPoints;
    custom.loyaltyDiscountAmount = discountAmount;
}

/**
 * Apply a checkout redemption request and prepare its AJAX response.
 * @param {?dw.order.Basket} basket - current basket
 * @param {dw.customer.Customer} shopper - current storefront customer
 * @param {string} action - apply or remove
 * @param {string} points - submitted points for apply
 * @returns {Object} HTTP status and response body
 */
function updateRedemptionResponse(basket, shopper, action, points) {
    var result = updateRedemption(basket, shopper, action, points);
    if (!result.ok) {
        return {
            statusCode: 400,
            body: {
                error: true,
                reason: result.reason,
                errorMessage: Resource.msg('error.loyalty.' + result.reason, 'loyalty',
                    Resource.msg('error.loyalty.update', 'loyalty', null))
            }
        };
    }

    var Totals = require('*/cartridge/models/totals');
    return {
        statusCode: 200,
        body: {
            error: false,
            totals: new Totals(basket)
        }
    };
}

module.exports = {
    getPreferences: getPreferences,
    getSelectedPoints: getSelectedPoints,
    getCheckoutState: getCheckoutState,
    validateAppliedRedemption: validateAppliedRedemption,
    getRedemptionAdjustments: getRedemptionAdjustments,
    removeRedemptionAdjustments: removeRedemptionAdjustments,
    syncRedemption: syncRedemption,
    updateRedemptionResponse: updateRedemptionResponse,
    recordOrderPoints: recordOrderPoints
};
