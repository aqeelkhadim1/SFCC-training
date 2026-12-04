/* eslint-disable */
// @ts-nocheck
'use strict';

var Money = require('dw/value/Money');
var formatMoney = require('dw/util/StringUtils').formatMoney;
var renderTemplateHelper = require('*/cartridge/scripts/renderTemplateHelper');
var baseTotals = module.superModule;
var loyaltyHelper = require('*/cartridge/scripts/helpers/loyaltyHelper');

function getGiftWrappingHelper() {
    try {
        return require('*/cartridge/scripts/helpers/giftWrappingHelper');
    } catch (e) {
        return null;
    }
}

function getCurrencyCode(container) {
    return (container && container.currencyCode) || session.getCurrency().getCurrencyCode();
}

/**
 * Extends TotalsModel to separate Loyalty Points PriceAdjustment from promo Order Discounts
 * and expose loyaltyPointsEarned on placed Orders (plus Task 6 Gift Wrapping if present).
 * @param {dw.order.LineItemCtnr} lineItemContainer - Current basket or order
 */
function totals(lineItemContainer) {
    baseTotals.call(this, lineItemContainer);

    var currencyCode = getCurrencyCode(lineItemContainer);
    var excludedDiscountIds = {};

    var giftWrappingHelper = getGiftWrappingHelper();
    if (giftWrappingHelper) {
        var giftWrapPa = giftWrappingHelper.getGiftWrapPriceAdjustment(lineItemContainer);
        var giftWrapMoney = giftWrappingHelper.getGiftWrapChargeMoney(lineItemContainer);
        this.orderGiftWrappingConfig = giftWrappingHelper.getConfig(lineItemContainer);
        this.isOrderGiftWrapped = Boolean(giftWrapMoney && giftWrapMoney.available);

        if (this.isOrderGiftWrapped) {
            if (this.orderLevelDiscountTotal && typeof this.orderLevelDiscountTotal.value === 'number') {
                var adjustedAfterWrap = this.orderLevelDiscountTotal.value + giftWrapMoney.value;
                this.orderLevelDiscountTotal = {
                    value: adjustedAfterWrap,
                    formatted: formatMoney(new Money(adjustedAfterWrap, currencyCode))
                };
            }
            if (giftWrapPa) {
                excludedDiscountIds[giftWrapPa.UUID] = true;
            }
            this.orderGiftWrappingTotal = {
                value: giftWrapMoney.value,
                formatted: formatMoney(giftWrapMoney)
            };
        } else {
            this.orderGiftWrappingTotal = { value: 0, formatted: '-' };
        }
    }

    var loyaltyPa = loyaltyHelper.getLoyaltyPriceAdjustment(lineItemContainer);
    var loyaltyMoney = loyaltyHelper.getLoyaltyDiscountMoney(lineItemContainer);

    if (loyaltyMoney && loyaltyMoney.available) {
        if (this.orderLevelDiscountTotal && typeof this.orderLevelDiscountTotal.value === 'number') {
            var promoOnlyDiscount = Math.max(0, this.orderLevelDiscountTotal.value - loyaltyMoney.value);
            this.orderLevelDiscountTotal = {
                value: promoOnlyDiscount,
                formatted: formatMoney(new Money(promoOnlyDiscount, currencyCode))
            };
        }
        if (loyaltyPa) {
            excludedDiscountIds[loyaltyPa.UUID] = true;
        }
        var pointsUsed = lineItemContainer && lineItemContainer.custom
            ? (Number(lineItemContainer.custom.loyaltyPointsUsed) || 0)
            : 0;
        this.loyaltyDiscountTotal = {
            value: loyaltyMoney.value,
            formatted: formatMoney(loyaltyMoney),
            pointsUsed: pointsUsed
        };
    } else {
        this.loyaltyDiscountTotal = {
            value: 0,
            formatted: '-',
            pointsUsed: 0
        };
    }

    // Expose earned points on placed Orders (for Order Confirmation receipt display).
    var isPlacedOrder = Boolean(lineItemContainer && 'orderNo' in lineItemContainer && lineItemContainer.orderNo);
    if (isPlacedOrder && loyaltyHelper.isRegisteredCustomer(lineItemContainer.customer)) {
        var storedEarned = lineItemContainer.custom && 'loyaltyPointsEarned' in lineItemContainer.custom
            ? Number(lineItemContainer.custom.loyaltyPointsEarned)
            : NaN;
        this.loyaltyPointsEarned = isFinite(storedEarned) && storedEarned > 0
            ? storedEarned
            : loyaltyHelper.calculateEarnedPoints(lineItemContainer);
    } else {
        this.loyaltyPointsEarned = 0;
    }

    if (Object.keys(excludedDiscountIds).length && Array.isArray(this.discounts)) {
        this.discounts = this.discounts.filter(function (item) {
            return !excludedDiscountIds[item.UUID];
        });
        this.discountsHtml = renderTemplateHelper.getRenderedHtml(
            { totals: { discounts: this.discounts } },
            'cart/cartCouponDisplay'
        );
    }
}

module.exports = totals;
