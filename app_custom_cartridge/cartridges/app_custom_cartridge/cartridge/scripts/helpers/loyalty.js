'use strict';

var Money = require('dw/value/Money');
var Site = require('dw/system/Site');

var MAX_POINTS = 2147483647;
var GIFT_WRAP_IDS = ['ORDER_GIFT_WRAP', 'order-gift-wrapping'];
var DISCOUNT_ID = 'LOYALTY_DISCOUNT';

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
 * Sum unused points across validated earning entries.
 * @param {Array} entries - validated ledger entries in earning order
 * @returns {number} total available points
 */
function getAvailablePoints(entries) {
    return entries.reduce(function (total, entry) {
        return total + (entry.earnedPoints - entry.usedPoints);
    }, 0);
}

/**
 * Read the usage status of a validated earning entry.
 * @param {Object} entry - validated ledger entry
 * @returns {?string} unused, partially-used, fully-used, or null for an entry without earnings
 */
function getUsageStatus(entry) {
    if (entry.earnedPoints === 0) {
        return null;
    }
    if (entry.usedPoints === 0) {
        return 'unused';
    }
    return entry.usedPoints === entry.earnedPoints ? 'fully-used' : 'partially-used';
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
        entries = rawHistory == null || rawHistory === '' ? [] : JSON.parse(rawHistory);
    } catch (e) {
        return { ok: false, reason: 'invalid-history' };
    }

    var seenOrders = Object.create(null);
    if (!Array.isArray(entries) || !entries.every(function (entry) {
        if (!entry || typeof entry.orderId !== 'string' || !entry.orderId.trim()
            || seenOrders[entry.orderId] || !isPointCount(entry.earnedPoints)
            || !isPointCount(entry.usedPoints) || entry.usedPoints > entry.earnedPoints) {
            return false;
        }
        seenOrders[entry.orderId] = true;
        return true;
    })) {
        return { ok: false, reason: 'invalid-history' };
    }

    var balance = getAvailablePoints(entries);
    var storedBalance = custom.loyaltyPointsBalance;
    if (!isPointCount(balance) || balance !== (storedBalance == null ? 0 : storedBalance)) {
        return { ok: false, reason: 'inconsistent-balance' };
    }
    return { ok: true, entries: entries, balance: balance };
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
 * Convert a whole redemption increment into a positive discount amount.
 * @param {number} points - points to convert
 * @param {string} currencyCode - eligible merchandise currency
 * @param {Object} preferences - loyalty settings from getPreferences
 * @returns {?dw.value.Money} discount amount, or null for invalid input
 */
function calculateDiscount(points, currencyCode, preferences) {
    if (!preferences.valid || !isPointCount(points) || points % preferences.redemptionRate !== 0) {
        return null;
    }
    return new Money(points / preferences.redemptionRate, currencyCode);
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
 * @returns {Object} accepted points and discount, or a failure reason
 */
function validateRedemption(points, customer, eligibleAmount, preferences) {
    var eligibilityError = getEligibilityError(customer, preferences);
    if (eligibilityError) {
        return { ok: false, reason: eligibilityError };
    }
    if (!isPointCount(points)) {
        return { ok: false, reason: 'invalid-points' };
    }
    if (points === 0) {
        return { ok: true, points: 0, discount: null };
    }
    if (points < preferences.minimumRedemption || points % preferences.redemptionRate !== 0) {
        return { ok: false, reason: 'invalid-redemption-increment' };
    }

    var history = readHistory(customer.profile);
    if (!history.ok) {
        return history;
    }
    if (points > history.balance) {
        return { ok: false, reason: 'insufficient-points' };
    }
    if (!eligibleAmount || !eligibleAmount.available || eligibleAmount.value <= 0) {
        return { ok: false, reason: 'invalid-eligible-amount' };
    }

    var discount = calculateDiscount(points, eligibleAmount.currencyCode, preferences);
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

/**
 * Check basket ownership and gate the unfinished redemption flow to development instances.
 * @param {dw.order.Basket} basket - current basket
 * @param {dw.customer.Customer} shopper - current storefront customer
 * @param {Object} preferences - site loyalty preferences
 * @returns {?string} rejection reason, or null on success
 */
function getRedemptionError(basket, shopper, preferences) {
    var System = require('dw/system/System');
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
    if (getRedemptionError(basket, shopper, preferences)) {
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
 * @returns {Object} validated redemption or rejection reason
 */
function validateAppliedRedemption(container, points, shopper, preferences) {
    var error = getRedemptionError(container, shopper, preferences);
    if (error) {
        return { ok: false, reason: error };
    }
    var adjustments = getRedemptionAdjustments(container);
    if (!points || adjustments.length !== 1) {
        return { ok: false, reason: 'invalid-redemption-adjustment' };
    }
    var result = validateRedemption(points, shopper, getEligibleMerchandiseAmount(container), preferences);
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
    var points = custom.loyaltyPointsToRedeem;
    var adjustments = getRedemptionAdjustments(basket);
    if (!points && !adjustments.length) {
        return;
    }

    var preferences = getPreferences();
    var result = points && !getRedemptionError(basket, shopper, preferences)
        ? validateRedemption(points, shopper, getEligibleMerchandiseAmount(basket), preferences) : null;
    if (!result || !result.ok) {
        removeRedemptionAdjustments(basket);
        custom.loyaltyPointsToRedeem = 0;
        return;
    }

    var adjustment = adjustments.shift();
    adjustments.forEach(function (duplicate) {
        basket.removePriceAdjustment(duplicate);
    });
    if (!adjustment) {
        var Resource = require('dw/web/Resource');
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
 * @returns {Object} updated loyalty state or a rejection reason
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

    var basketCalculationHelpers = require('*/cartridge/scripts/helpers/basketCalculationHelpers');
    var Transaction = require('dw/system/Transaction');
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
            var history = readHistory(shopper.profile);
            return {
                ok: true,
                selectedPoints: points,
                availablePoints: history.ok ? history.balance : null,
                discountAmount: adjustment ? -adjustment.basePrice.value : 0
            };
        });
    } catch (e) {
        if (!calculationMismatch) {
            throw e;
        }
        return { ok: false, reason: 'redemption-calculation-changed' };
    }
}

/**
 * Allocate redemption against oldest earnings first without modifying the input ledger.
 * @param {Array} entries - validated ledger entries in earning order
 * @param {number} points - points to deduct
 * @returns {?Array} updated entries, or null if the deduction cannot be satisfied
 */
function deductFIFO(entries, points) {
    if (!isPointCount(points) || points > getAvailablePoints(entries)) {
        return null;
    }

    var remaining = points;
    return entries.map(function (entry) {
        var used = Math.min(remaining, entry.earnedPoints - entry.usedPoints);
        remaining -= used;
        if (used === 0) {
            return entry;
        }
        return {
            orderId: entry.orderId,
            earnedPoints: entry.earnedPoints,
            usedPoints: entry.usedPoints + used
        };
    });
}

/**
 * Check for a previously processed order, including entries with zero earnings.
 * @param {Array} entries - validated ledger entries
 * @param {string} orderNo - native order number
 * @returns {boolean} whether the order is present in the ledger
 */
function hasProcessedOrder(entries, orderNo) {
    return entries.some(function (entry) {
        return entry.orderId === orderNo;
    });
}

/**
 * Apply an order to the ledger inside the caller's placement transaction.
 * @param {dw.customer.Customer} customer - current native customer verified to own the order
 * @param {string} orderNo - native order number
 * @param {number} redeemedPoints - final validated redemption for the order
 * @param {number} earnedPoints - points earned on the order
 * @param {Object} preferences - loyalty settings from getPreferences
 * @returns {Object} updated balance on success, or a failure reason with no profile writes
 */
function updateProfileLoyalty(customer, orderNo, redeemedPoints, earnedPoints, preferences) {
    var eligibilityError = getEligibilityError(customer, preferences);
    if (eligibilityError) {
        return { ok: false, reason: eligibilityError };
    }
    if (typeof orderNo !== 'string' || !orderNo.trim() || !isPointCount(earnedPoints)
        || !isPointCount(redeemedPoints)
        || (redeemedPoints > 0 && (redeemedPoints < preferences.minimumRedemption
            || redeemedPoints % preferences.redemptionRate !== 0))) {
        return { ok: false, reason: 'invalid-order-entry' };
    }

    var profile = customer.profile;
    var history = readHistory(profile);
    if (!history.ok) {
        return history;
    }
    if (hasProcessedOrder(history.entries, orderNo)) {
        return { ok: false, reason: 'already-processed' };
    }
    if (redeemedPoints > history.balance) {
        return { ok: false, reason: 'insufficient-points' };
    }

    var balance = history.balance - redeemedPoints + earnedPoints;
    if (!isPointCount(balance)) {
        return { ok: false, reason: 'balance-out-of-range' };
    }
    var entries = deductFIFO(history.entries, redeemedPoints);
    entries.push({ orderId: orderNo, earnedPoints: earnedPoints, usedPoints: 0 });
    profile.custom.loyaltyPointsHistory = JSON.stringify(entries);
    profile.custom.loyaltyPointsBalance = balance;
    return { ok: true, balance: balance };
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
        var Resource = require('dw/web/Resource');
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
            totals: new Totals(basket),
            loyalty: {
                selectedPoints: result.selectedPoints,
                availablePoints: result.availablePoints,
                discountAmount: result.discountAmount
            }
        }
    };
}

module.exports = {
    getPreferences: getPreferences,
    readHistory: readHistory,
    getAvailablePoints: getAvailablePoints,
    getUsageStatus: getUsageStatus,
    calculateEarnedPoints: calculateEarnedPoints,
    calculateDiscount: calculateDiscount,
    validateRedemption: validateRedemption,
    getCheckoutState: getCheckoutState,
    getEligibleMerchandiseAmount: getEligibleMerchandiseAmount,
    validateAppliedRedemption: validateAppliedRedemption,
    getRedemptionAdjustments: getRedemptionAdjustments,
    removeRedemptionAdjustments: removeRedemptionAdjustments,
    syncRedemption: syncRedemption,
    updateRedemption: updateRedemption,
    updateRedemptionResponse: updateRedemptionResponse,
    deductFIFO: deductFIFO,
    hasProcessedOrder: hasProcessedOrder,
    updateProfileLoyalty: updateProfileLoyalty
};
