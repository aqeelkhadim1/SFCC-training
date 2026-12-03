'use strict';

/* global customer, request */

var Logger = require('dw/system/Logger');
var Order = require('dw/order/Order');
var OrderMgr = require('dw/order/OrderMgr');
var Transaction = require('dw/system/Transaction');
var loyalty = require('*/cartridge/scripts/helpers/loyalty');
var baseHelpers = module.superModule;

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
 * Validate that the final basket still matches the selected redemption before payment.
 * @param {Object} req - SFRA request
 * @param {dw.order.Basket} basket - current basket after final recalculation
 * @returns {Object} native payment validation result with an error flag
 */
checkoutHelpers.validatePayment = function (req, basket) {
    var requestData = getRequestData();
    var redemption = getBasketRedemption(basket);
    var snapshot = requestData && requestData.loyaltyRedemptionSnapshot;
    if ((snapshot && snapshot !== JSON.stringify(redemption))
        || (redemption && (!snapshot || !loyalty.validateAppliedRedemption(
            basket, redemption.points, req.currentCustomer.raw, loyalty.getPreferences()
        ).ok))) {
        if (requestData) {
            requestData.loyaltyRedemptionError = true;
        }
        return { error: true };
    }

    var result = baseHelpers.validatePayment(req, basket);
    if (redemption && !result.error) {
        requestData.loyaltyRedemptionValidated = true;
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
            Logger.error('Unable to fail order {0} after a loyalty error.', order.orderNo);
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
    if (!redemption && !(requestData && requestData.loyaltyRedemptionValidated)) {
        return baseHelpers.createOrder(basket);
    }
    if (!requestData || !requestData.loyaltyRedemptionValidated
        || requestData.loyaltyRedemptionSnapshot !== JSON.stringify(redemption)) {
        if (requestData) {
            requestData.loyaltyRedemptionError = true;
        }
        return null;
    }

    var order = baseHelpers.createOrder(basket);
    if (!order) {
        return null;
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
 * Place an eligible shopper's order and award points in the same transaction.
 * @param {dw.order.Order} order - authorized order to place
 * @param {Object} fraudDetectionStatus - native fraud check result
 * @returns {Object} native placement result with an error flag
 */
checkoutHelpers.placeOrder = function (order, fraudDetectionStatus) {
    var shopper = typeof customer === 'undefined' ? null : customer;
    var custom = order.custom;
    var hasRedemption = custom.loyaltyPointsRedeemed || custom.loyaltyDiscountAmount
        || loyalty.getRedemptionAdjustments(order).length;
    var isEligibleShopper = shopper && shopper.authenticated && shopper.registered
        && shopper.profile && shopper.profile.customerNo === order.customerNo;
    if (!hasRedemption && !isEligibleShopper) {
        return baseHelpers.placeOrder(order, fraudDetectionStatus);
    }

    var preferences = loyalty.getPreferences();
    if (!hasRedemption && !preferences.enabled) {
        return baseHelpers.placeOrder(order, fraudDetectionStatus);
    }
    if (order.status.value !== Order.ORDER_STATUS_CREATED) {
        return { error: true };
    }

    try {
        Transaction.wrap(function () {
            var redeemedPoints = custom.loyaltyPointsRedeemed || 0;
            var discountAmount = 0;
            if (hasRedemption) {
                var redemption = loyalty.validateAppliedRedemption(order, redeemedPoints, shopper, preferences);
                if (!redemption.ok || redemption.discount.value !== custom.loyaltyDiscountAmount) {
                    throw new Error('Order redemption no longer valid: ' + (redemption.reason || 'discount-changed'));
                }
                discountAmount = redemption.discount.value;
            }

            var history = loyalty.readHistory(shopper.profile);
            if (!history.ok) {
                throw new Error('Loyalty history unavailable: ' + history.reason);
            }
            if (loyalty.hasProcessedOrder(history.entries, order.orderNo)) {
                throw new Error('Order already recorded in the loyalty history.');
            }

            var earnedPoints = loyalty.calculateEarnedPoints(order, preferences);
            if (earnedPoints === null) {
                throw new Error('Unable to calculate loyalty points.');
            }

            var status = OrderMgr.placeOrder(order);
            if (status.isError()) {
                throw new Error('Order placement returned an error.');
            }

            var result = loyalty.updateProfileLoyalty(shopper, order.orderNo, redeemedPoints, earnedPoints, preferences);
            if (!result.ok) {
                throw new Error('Unable to update loyalty history: ' + result.reason);
            }

            custom.loyaltyPointsEarned = earnedPoints;
            custom.loyaltyPointsRedeemed = redeemedPoints;
            custom.loyaltyDiscountAmount = discountAmount;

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
