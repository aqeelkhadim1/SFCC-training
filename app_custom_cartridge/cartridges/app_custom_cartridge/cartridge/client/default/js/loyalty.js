'use strict';

/* global $ */

var summary = require('base/checkout/summary');

$(function () {
    var $section = $('[data-checkout-loyalty]');
    if (!$section.length) {
        return;
    }

    var $body = $('body');
    var $placeOrder = $('.place-order');
    var $points = $section.find('[data-loyalty-points]');
    var $csrf = $section.find('[data-loyalty-csrf]');
    var availablePoints = Number($section.attr('data-available-points'));
    var selectedPoints = Number($section.attr('data-selected-points'));
    var pending = false;
    var restorePlaceOrderDisabled;

    /**
     * Update the loyalty controls from the last server state.
     */
    function updateControls() {
        $points.prop('disabled', pending || !availablePoints);
        $section.find('[data-loyalty-action="apply"]').prop('disabled', pending || !availablePoints);
        $section.find('[data-loyalty-action="remove"]').prop('disabled', pending || !selectedPoints);
    }

    /**
     * Announce the result of a redemption request or recalculation.
     * @param {string} message - localized status message
     * @param {boolean} error - whether to style the message as an error
     */
    function showMessage(message, error) {
        $section.find('[data-loyalty-message]').toggleClass('text-danger', error).text(message);
    }

    /**
     * Synchronize the loyalty panel and the discount breakdown.
     * @param {?Object} state - current loyalty state from the totals model
     */
    function renderState(state) {
        var $discount = $('[data-loyalty-discount]');
        $section.prop('hidden', !state);
        $discount.prop('hidden', !state || !state.discountFormatted);
        $discount.find('[data-loyalty-discount-amount]').text(state ? state.discountFormatted : '');
        if (!state) {
            availablePoints = 0;
            selectedPoints = 0;
            updateControls();
            return;
        }

        availablePoints = state.availablePoints;
        if (selectedPoints !== state.selectedPoints) {
            selectedPoints = state.selectedPoints;
            $points.val(selectedPoints || '');
        }
        $section.find('[data-loyalty-balance]').prop('hidden', availablePoints === null);
        $section.find('[data-loyalty-available]').text(availablePoints === null ? '' : availablePoints);
        $section.find('[data-loyalty-rate]').text(state.rateLabel);
        $section.find('[data-loyalty-minimum]').text(state.minimumLabel);
        $section.find('[data-loyalty-selection]').prop('hidden', !selectedPoints);
        $section.find('[data-loyalty-selected]').text(selectedPoints);
        updateControls();
    }

    $body.on('checkout:updateCheckoutView', function (event, data) {
        if (data.csrfToken) {
            $csrf.val(data.csrfToken);
        }
        var previousSelection = selectedPoints;
        var state = data.order.totals.loyalty;
        renderState(state);
        if (state && previousSelection && previousSelection !== selectedPoints) {
            showMessage($section.attr('data-changed-message'), true);
        } else if (state && state.availablePoints === null) {
            showMessage($section.attr('data-unavailable-message'), true);
        }
    });

    // Handle the bubbled event after native checkout has updated the button.
    $(document).on('checkout:disableButton checkout:enableButton', function (event, buttons) {
        if (pending && $(buttons).is('.place-order')) {
            restorePlaceOrderDisabled = event.type === 'checkout:disableButton';
            $placeOrder.prop('disabled', true);
        }
    });

    $section.on('click', '[data-loyalty-action]', function () {
        if (pending || $placeOrder.prop('disabled') || this.disabled) {
            return;
        }
        var action = $(this).attr('data-loyalty-action');
        var data = { action: action, points: $points.val() };
        data[$csrf.attr('name')] = $csrf.val();

        pending = true;
        restorePlaceOrderDisabled = $placeOrder.prop('disabled');
        $placeOrder.prop('disabled', true);
        $section.attr('aria-busy', 'true');
        updateControls();
        showMessage('', false);

        $.ajax({
            url: $section.attr('data-update-url'),
            type: 'POST',
            dataType: 'json',
            data: data
        }).done(function (response) {
            if (!response || response.error || !response.totals) {
                showMessage($section.attr('data-error-message'), true);
                return;
            }
            summary.updateTotals(response.totals);
            renderState(response.totals.loyalty);
            showMessage($section.attr(action === 'apply' ? 'data-applied-message' : 'data-removed-message'), false);
        }).fail(function (xhr) {
            var error = xhr.responseJSON;
            showMessage((error && error.errorMessage) || $section.attr('data-error-message'), true);
        }).always(function () {
            pending = false;
            $placeOrder.prop('disabled', restorePlaceOrderDisabled);
            $section.attr('aria-busy', 'false');
            updateControls();
        });
    });
});
