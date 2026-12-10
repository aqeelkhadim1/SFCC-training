'use strict';

/* global customer */

var Basket = require('dw/order/Basket');
var Money = require('dw/value/Money');
var Resource = require('dw/web/Resource');
var BaseTotals = module.superModule;
var formatMoney = require('dw/util/StringUtils').formatMoney;
var loyalty = require('*/cartridge/scripts/helpers/loyalty');
var orderGiftWrapping = require('*/cartridge/scripts/helpers/orderGiftWrapping');
var renderTemplateHelper = require('*/cartridge/scripts/renderTemplateHelper');

/**
 * Extend SFRA totals with checkout loyalty state and a dedicated order gift wrapping amount.
 * @param {dw.order.LineItemCtnr} lineItemContainer - basket or order being displayed
 */
function Totals(lineItemContainer) {
    BaseTotals.call(this, lineItemContainer);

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

    if (lineItemContainer instanceof Basket) {
        this.noPaymentRequired = loyalty.isZeroPayable(lineItemContainer);
        var state = loyalty.getCheckoutState(lineItemContainer, typeof customer === 'undefined' ? null : customer);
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
    }
}

module.exports = Totals;
