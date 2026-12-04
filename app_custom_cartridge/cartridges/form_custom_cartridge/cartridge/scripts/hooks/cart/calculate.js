/* eslint-disable */
// @ts-nocheck
'use strict';

var baseCalculate = require('app_storefront_base/cartridge/scripts/hooks/cart/calculate');
var loyaltyHelper = require('*/cartridge/scripts/helpers/loyaltyHelper');

function getGiftWrappingHelper() {
    try {
        return require('*/cartridge/scripts/helpers/giftWrappingHelper');
    } catch (e) {
        return null;
    }
}

/**
 * Extends dw.order.calculateTax to sync order-level Gift Wrapping (if active) and
 * Loyalty Points negative PriceAdjustment before calculating tax and basket totals.
 * @param {dw.order.Basket} basket - Current basket
 * @returns {dw.system.Status}
 */
exports.calculateTax = function (basket) {
    var giftWrappingHelper = getGiftWrappingHelper();
    var giftWrapCharge = giftWrappingHelper
        ? giftWrappingHelper.syncGiftWrapPriceAdjustment(basket)
        : 0;
    var loyaltyDiscount = loyaltyHelper.syncLoyaltyPriceAdjustment(basket);

    var status = baseCalculate.calculateTax(basket);

    if ((giftWrapCharge > 0 || loyaltyDiscount > 0)
        && basket
        && typeof basket.updateOrderLevelPriceAdjustmentTax === 'function') {
        basket.updateOrderLevelPriceAdjustmentTax();
    }

    return status;
};
