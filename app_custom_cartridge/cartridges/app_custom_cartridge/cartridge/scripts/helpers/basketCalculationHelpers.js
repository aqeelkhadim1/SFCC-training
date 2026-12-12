'use strict';

/* global customer */

var TaxMgr = require('dw/order/TaxMgr');
var base = module.superModule;
var collections = require('*/cartridge/scripts/util/collections');
var loyalty = require('*/cartridge/scripts/helpers/loyalty');
var orderGiftWrapping = require('*/cartridge/scripts/helpers/orderGiftWrapping');
var storeCredit = require('*/cartridge/scripts/helpers/storeCredit');

/**
 * Calculate the payable total including the final wrapping fee and tax.
 * @param {dw.order.Basket} basket - Current basket
 */
function calculatePayableTotal(basket) {
    base.calculateTotals(basket);
    orderGiftWrapping.finalizeCalculation(basket);
}

/**
 * Recalculate promotions, wrapping, loyalty, and taxes.
 * @param {dw.order.Basket} basket - current basket
 */
function calculateTotals(basket) {
    orderGiftWrapping.prepareCalculation(basket);
    loyalty.removeRedemptionAdjustments(basket);

    var custom = basket.custom;
    var selectedPoints = custom.loyaltyPointsToRedeem;
    var shopper = typeof customer === 'undefined' ? null : customer;
    var hasCreditBalance = selectedPoints && storeCredit.getBalance(basket, shopper) > 0;
    var credit;
    var fullyCovered = false;
    if (selectedPoints && (hasCreditBalance || TaxMgr.getTaxationPolicy() === TaxMgr.TAX_POLICY_GROSS)) {
        // Calculate the total before loyalty so Store Credit has first priority.
        custom.loyaltyPointsToRedeem = 0;
        try {
            if (hasCreditBalance) {
                calculatePayableTotal(basket);
                credit = storeCredit.getPayment(basket, shopper);
                fullyCovered = Boolean(credit && !credit.remaining.value);
            } else {
                base.calculateTotals(basket);
            }
        } finally {
            if (!fullyCovered) {
                custom.loyaltyPointsToRedeem = selectedPoints;
            }
        }
        if (!fullyCovered) {
            orderGiftWrapping.prepareCalculation(basket);
        }
    }

    if (!fullyCovered) {
        calculatePayableTotal(basket);
        // The discount, including any change in tax, must fit the amount left after credit.
        if (credit && basket.totalGrossPrice.compareTo(credit.amount) < 0) {
            custom.loyaltyPointsToRedeem = 0;
            loyalty.removeRedemptionAdjustments(basket);
            orderGiftWrapping.prepareCalculation(basket);
            calculatePayableTotal(basket);
        }
    }
    if (custom.loyaltyPointsToRedeem && !loyalty.getRedemptionAdjustments(basket).length) {
        custom.loyaltyPointsToRedeem = 0;
    }

    if (basket.paymentInstruments.length) {
        if (loyalty.isZeroPayable(basket)) {
            basket.removeAllPaymentInstruments();
        } else {
            // A reopened basket may still contain the instrument staged for a failed order.
            collections.forEach(basket.getPaymentInstruments(storeCredit.METHOD), function (instrument) {
                basket.removePaymentInstrument(instrument);
            });
        }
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
