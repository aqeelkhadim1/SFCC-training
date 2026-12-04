/* eslint-disable */
// @ts-nocheck
'use strict';

var Transaction = require('dw/system/Transaction');
var baseHelpers = module.superModule;

var extended = {};
Object.keys(baseHelpers).forEach(function (key) {
    extended[key] = baseHelpers[key];
});

/**
 * Extends createOrder to copy Loyalty Points redemption attributes (and gift wrap
 * attributes if defined) from the current Basket onto the created Order.
 * @param {dw.order.Basket} currentBasket - Current basket
 * @returns {dw.order.Order|null}
 */
extended.createOrder = function (currentBasket) {
    var order = baseHelpers.createOrder(currentBasket);
    if (order && currentBasket && currentBasket.custom) {
        Transaction.wrap(function () {
            if ('loyaltyPointsUsed' in currentBasket.custom && 'loyaltyPointsUsed' in order.custom) {
                order.custom.loyaltyPointsUsed = Number(currentBasket.custom.loyaltyPointsUsed) || 0;
            }
            if ('loyaltyDiscountAmount' in currentBasket.custom && 'loyaltyDiscountAmount' in order.custom) {
                order.custom.loyaltyDiscountAmount = Number(currentBasket.custom.loyaltyDiscountAmount) || 0;
            }
            if ('isOrderGiftWrapped' in currentBasket.custom && 'isOrderGiftWrapped' in order.custom) {
                order.custom.isOrderGiftWrapped = Boolean(currentBasket.custom.isOrderGiftWrapped);
            }
            if ('orderGiftWrappingCharge' in currentBasket.custom && 'orderGiftWrappingCharge' in order.custom) {
                order.custom.orderGiftWrappingCharge = currentBasket.custom.orderGiftWrappingCharge || 0;
            }
        });
    }
    return order;
};

module.exports = extended;
