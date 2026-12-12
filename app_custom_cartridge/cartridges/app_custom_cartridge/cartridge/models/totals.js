'use strict';

/* global customer */

var Basket = require('dw/order/Basket');
var Money = require('dw/value/Money');
var Resource = require('dw/web/Resource');
var BaseTotals = module.superModule;
var formatMoney = require('dw/util/StringUtils').formatMoney;
var collections = require('*/cartridge/scripts/util/collections');
var loyalty = require('*/cartridge/scripts/helpers/loyalty');
var orderGiftWrapping = require('*/cartridge/scripts/helpers/orderGiftWrapping');
var storeCredit = require('*/cartridge/scripts/helpers/storeCredit');
var renderTemplateHelper = require('*/cartridge/scripts/renderTemplateHelper');

/**
 * Extend SFRA totals with checkout loyalty state and a dedicated order gift wrapping amount.
 * @param {dw.order.LineItemCtnr} lineItemContainer - basket or order being displayed
 */
function Totals(lineItemContainer) {
    BaseTotals.call(this, lineItemContainer);
    if (!lineItemContainer) {
        return;
    }

    var fee = orderGiftWrapping.getAdjustment(lineItemContainer);
    this.orderGiftWrappingCharge = fee ? formatMoney(fee.price) : null;
    if (fee) {
        var beforeOrderAdjustments = lineItemContainer.getAdjustedMerchandizeTotalPrice(false);
        var afterOrderAdjustments = lineItemContainer.getAdjustedMerchandizeTotalPrice(true);
        var orderDiscount = beforeOrderAdjustments.subtract(afterOrderAdjustments).add(fee.price);

        this.orderLevelDiscountTotal = { value: orderDiscount.value, formatted: formatMoney(orderDiscount) };
        this.discounts = this.discounts.filter(function (discount) { return discount.UUID !== fee.UUID; });
        this.discountsHtml = renderTemplateHelper.getRenderedHtml({ totals: { discounts: this.discounts } }, 'cart/cartCouponDisplay');
    }

    this.otherOrderDiscount = this.orderLevelDiscountTotal;
    var redemption = loyalty.getRedemptionAdjustments(lineItemContainer)[0];
    var loyaltyDiscount = redemption && redemption.price;
    if (loyaltyDiscount && loyaltyDiscount.available && loyaltyDiscount.value < 0) {
        this.loyaltyDiscount = formatMoney(loyaltyDiscount);
        var otherDiscount = new Money(this.orderLevelDiscountTotal.value, loyaltyDiscount.currencyCode).add(loyaltyDiscount);
        this.otherOrderDiscount = { value: otherDiscount.value, formatted: formatMoney(otherDiscount) };
    }

    var payment = null;
    if (lineItemContainer instanceof Basket) {
        var shopper = typeof customer === 'undefined' ? null : customer;
        payment = storeCredit.getPayment(lineItemContainer, shopper);
        this.noPaymentRequired = loyalty.isZeroPayable(lineItemContainer);
        this.cardPaymentRequired = !this.noPaymentRequired && (!payment || payment.remaining.value > 0);
        var state = loyalty.getCheckoutState(lineItemContainer, shopper);
        this.loyalty = state && {
            selectedPoints: state.selectedPoints,
            availablePoints: state.availablePoints,
            remainingPointsFormatted: state.availablePoints === null
                ? '' : Math.max(0, state.availablePoints - state.selectedPoints).toFixed(0),
            rateLabel: Resource.msgf(state.redemptionRate === 1 ? 'label.loyalty.rate.single' : 'label.loyalty.rate',
                'loyalty', null, state.redemptionRate,
                formatMoney(new Money(1, lineItemContainer.currencyCode))),
            minimumLabel: Resource.msgf('label.loyalty.minimum', 'loyalty', null, state.minimumRedemption)
        };
    } else {
        var instrument = collections.first(lineItemContainer.getPaymentInstruments(storeCredit.METHOD));
        if (instrument) {
            var amount = instrument.paymentTransaction.amount;
            payment = { amount: amount, remaining: lineItemContainer.totalGrossPrice.subtract(amount) };
        }
    }
    this.storeCredit = payment && {
        value: payment.amount.value,
        remainingValue: payment.remaining.value,
        applied: formatMoney(payment.amount),
        remaining: formatMoney(payment.remaining)
    };
    if (payment && payment.balance !== undefined && !payment.remaining.value) {
        var balance = new Money(payment.balance, payment.amount.currencyCode);
        this.storeCredit.balanceAfterPayment = formatMoney(balance.subtract(payment.amount));
    }
}

module.exports = Totals;
