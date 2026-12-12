'use strict';

/* global $ */

/**
 * Render the wrapping charge from the latest server totals.
 * @param {jQuery} $row - wrapping fee row
 * @param {Object} totals - basket or order totals
 */
function updateWrappingTotal($row, totals) {
    $row.prop('hidden', !totals.orderGiftWrappingCharge);
    $row.find('.order-gift-wrapping-amount').text(totals.orderGiftWrappingCharge || '');
}

$(function () {
    var $cartCredit = $('[data-cart-store-credit]');
    if ($cartCredit.length) {
        $(document).on('ajaxSuccess', function (event, xhr, settings, response) {
            if (!response || response.error || !/\/Cart-/.test(settings.url)) {
                return;
            }
            var cart = response.basket || response.cartModel || response.cart || response;
            if (cart.totals) {
                var credit = cart.totals.storeCredit;
                $cartCredit.prop('hidden', !credit);
                $cartCredit.find('[data-store-credit-applied]').text(credit ? credit.applied : '');
                $cartCredit.find('[data-store-credit-remaining]').text(credit ? credit.remaining : '');
            }
        });
    }

    $('body').on('checkout:updateCheckoutView', function (event, data) {
        updateWrappingTotal($('.order-gift-wrapping-total'), data.order.totals);
    });

    $('#order-gift-wrapping').on('change', function () {
        var $checkbox = $(this);
        var $wrapping = $checkbox.closest('[data-order-gift-wrapping]');
        var $error = $wrapping.find('.order-gift-wrapping-error');
        var $totals = $wrapping.closest('.totals');
        var data = { selected: this.checked };
        var previousSelection = !this.checked;
        data[$wrapping.attr('data-csrf-name')] = $wrapping.attr('data-csrf-token');

        $error.empty();
        $checkbox.prop('disabled', true);
        $.spinner().start();

        $.ajax({
            url: $wrapping.attr('data-update-url'),
            type: 'POST',
            data: data,
            dataType: 'json'
        }).done(function (response) {
            var totals = response.totals;
            var orderDiscount = totals.orderLevelDiscountTotal;
            $checkbox.prop('checked', response.orderGiftWrapping.selected);
            $wrapping.find('.order-gift-wrapping-price').text(response.orderGiftWrapping.price);
            $totals.find('.shipping-cost').text(totals.totalShippingCost);
            $totals.find('.tax-total').text(totals.totalTax);
            $totals.find('.grand-total').text(totals.grandTotal);
            $totals.find('.order-discount').toggleClass('hide-order-discount', orderDiscount.value <= 0);
            $totals.find('.order-discount-total').text('- ' + orderDiscount.formatted);
            $totals.find('.coupons-and-promos').html(totals.discountsHtml);
            updateWrappingTotal($totals.find('.order-gift-wrapping-total'), totals);
            $('body').trigger('cart:update');
        }).fail(function (response) {
            $checkbox.prop('checked', previousSelection);
            var error = response.responseJSON;
            $error.text((error && error.errorMessage) || $wrapping.attr('data-error-message'));
        }).always(function () {
            $.spinner().stop();
            $checkbox.prop('disabled', false);
        });
    });
});
