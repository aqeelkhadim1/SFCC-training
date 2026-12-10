'use strict';

/* global customer */

var TaxMgr = require('dw/order/TaxMgr');
var base = module.superModule;
var loyalty = require('*/cartridge/scripts/helpers/loyalty');
var orderGiftWrapping = require('*/cartridge/scripts/helpers/orderGiftWrapping');

/**
 * Recalculate promotions, wrapping, loyalty, and taxes.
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
        try {
            base.calculateTotals(basket);
        } finally {
            custom.loyaltyPointsToRedeem = selectedPoints;
        }
        orderGiftWrapping.prepareCalculation(basket);
    }

    base.calculateTotals(basket);
    if (custom.loyaltyPointsToRedeem && !loyalty.getRedemptionAdjustments(basket).length) {
        custom.loyaltyPointsToRedeem = 0;
    }
    orderGiftWrapping.finalizeCalculation(basket);

    if (loyalty.isZeroPayable(basket) && basket.paymentInstruments.length) {
        basket.removeAllPaymentInstruments();
    }
}

/**
 * Synchronize wrapping and loyalty between native promotions and tax calculation.
 * @param {dw.order.Basket} basket - current basket
 * @returns {Object} tax calculation data from the inherited provider
 */
function calculateTaxes(basket) {
    var fee = orderGiftWrapping.syncAdjustment(basket);
    if (fee && basket.custom.loyaltyPointsToRedeem && TaxMgr.getTaxationPolicy() === TaxMgr.TAX_POLICY_GROSS) {
        // Use the product tax rates refreshed by the first calculation pass to value the fee net of tax.
        basket.updateOrderLevelPriceAdjustmentTax();
    }
    loyalty.syncRedemption(basket, typeof customer === 'undefined' ? null : customer);
    return base.calculateTaxes(basket);
}

module.exports = {
    calculateTaxes: calculateTaxes,
    calculateTotals: calculateTotals
};
