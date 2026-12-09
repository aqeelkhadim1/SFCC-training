'use strict';

/* global customer */

var TaxMgr = require('dw/order/TaxMgr');
var base = module.superModule;
var loyalty = require('*/cartridge/scripts/helpers/loyalty');
var orderGiftWrapping = require('*/cartridge/scripts/helpers/orderGiftWrapping');

/**
 * Recalculate promotions and taxes, retaining the existing wrapping fee calculation.
 * @param {dw.order.Basket} basket - current basket
 */
function calculateTotals(basket) {
    orderGiftWrapping.prepareCalculation(basket);
    loyalty.removeRedemptionAdjustments(basket);

    var custom = basket.custom;
    var selectedPoints = custom.loyaltyPointsToRedeem;
    if (selectedPoints && TaxMgr.getTaxationPolicy() === TaxMgr.TAX_POLICY_GROSS) {
        // Refresh the tax-exclusive merchandise value before applying a discount to gross prices.
        custom.loyaltyPointsToRedeem = 0;
        base.calculateTotals(basket);
        custom.loyaltyPointsToRedeem = selectedPoints;
    }

    base.calculateTotals(basket);
    if (custom.loyaltyPointsToRedeem && !loyalty.getRedemptionAdjustments(basket).length) {
        custom.loyaltyPointsToRedeem = 0;
    }
    orderGiftWrapping.applyAdjustment(basket);

    if (loyalty.isZeroPayable(basket) && basket.paymentInstruments.length) {
        basket.removeAllPaymentInstruments();
    }
}

/**
 * Synchronize the discount between native promotions and tax calculation.
 * @param {dw.order.Basket} basket - current basket
 * @returns {Object} tax calculation data from the inherited provider
 */
function calculateTaxes(basket) {
    loyalty.syncRedemption(basket, typeof customer === 'undefined' ? null : customer);
    return base.calculateTaxes(basket);
}

module.exports = {
    calculateTaxes: calculateTaxes,
    calculateTotals: calculateTotals
};
