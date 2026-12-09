'use strict';

/* global $ */

var summary = require('base/checkout/summary');

$(function () {
    var $initialBillingForm = $('#dwfrm_billing');
    if (!$initialBillingForm.length) {
        return;
    }

    var $section = $('[data-checkout-loyalty]');
    var $body = $('body');
    var $placeOrder = $('.place-order');
    var $submitPayment = $('.submit-payment');
    var $checkoutButtons = $placeOrder.add($submitPayment);
    var noPaymentUrl = $initialBillingForm.attr('data-no-payment-url');
    var $points = $section.find('[data-loyalty-points]');
    var $csrf = $section.find('[data-loyalty-csrf]');
    var availablePoints = Number($section.attr('data-available-points'));
    var selectedPoints = Number($section.attr('data-selected-points'));
    var pending = false;
    var restoreDisabled;
    var noPayment = false;
    var paymentMethod;

    /**
     * Switch the native billing form between paid checkout and billing-only submission.
     * @param {boolean} covered - server has verified a zero gross total
     */
    function updatePaymentMode(covered) {
        var $billingForm = $('#dwfrm_billing');
        if (!$billingForm.length) {
            return;
        }

        var $paymentInformation = $billingForm.find('.payment-information');
        var $paymentControls = $billingForm.find('[data-checkout-payment-controls]');
        paymentMethod = $paymentInformation.data('payment-method-id') || paymentMethod
            || $paymentInformation.attr('data-paid-payment-method-id');
        // A blank method bypasses the native saved-card CVV check.
        var method = covered ? '' : paymentMethod;
        $paymentInformation.attr('data-payment-method-id', method).data('payment-method-id', method);
        $paymentControls.prop('disabled', covered).prop('hidden', covered);
        $billingForm.attr('action', covered ? noPaymentUrl : $billingForm.attr('data-paid-payment-url'));
        if (covered) {
            $('.payment-details').empty();
        }

        var modeChanged = covered !== noPayment;
        noPayment = covered;

        if (modeChanged && $('#checkout-main').attr('data-checkout-stage') === 'placeOrder') {
            $('.payment-summary .edit-button').trigger('click');
        }
    }

    updatePaymentMode($initialBillingForm.attr('data-no-payment-required') === 'true');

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
     * Refresh payment and loyalty controls from the server totals.
     * @param {Object} totals - current basket totals
     */
    function renderTotals(totals) {
        updatePaymentMode(totals.noPaymentRequired === true);
        if (!$section.length) {
            return;
        }

        var state = totals.loyalty;
        $section.prop('hidden', !state);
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
        $section.find('[data-loyalty-available]').text(state.remainingPointsFormatted);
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
        if (pending) {
            return;
        }
        var previousSelection = selectedPoints;
        renderTotals(data.order.totals);
        var state = data.order.totals.loyalty;
        if (state && previousSelection && previousSelection !== selectedPoints) {
            showMessage($section.attr('data-changed-message'), true);
        } else if (state && state.availablePoints === null) {
            showMessage($section.attr('data-unavailable-message'), true);
        }
    });

    var $document = $(document);

    // SFRA adds this form to the page just before submitting it to Order-Confirm.
    $document.on('submit', 'body > form', function () {
        var $confirmationForm = $(this);
        var $orderId = $confirmationForm.children('input[name="orderID"]');
        var $orderToken = $confirmationForm.children('input[name="orderToken"]');
        if ($orderId.length && $orderToken.length) {
            $orderId.add($orderToken).attr('type', 'hidden');
        }
    });

    // Native checkout advances the stage and starts its scroll before ajaxSuccess fires.
    $document.on('ajaxSuccess', function (event, xhr, settings, response) {
        if (noPayment && settings.url === noPaymentUrl && response && response.error === false
            && $('#checkout-main').attr('data-checkout-stage') === 'placeOrder') {
            $('html, body').stop(true);
            $placeOrder.trigger('focus');
        }
    });

    // Handle the bubbled event after native checkout has updated the button.
    $document.on('checkout:disableButton checkout:enableButton', function (event, buttons) {
        if (pending) {
            $checkoutButtons.filter(buttons).each(function () {
                restoreDisabled[$checkoutButtons.index(this)] = event.type === 'checkout:disableButton';
                this.disabled = true;
            });
        }
    });

    $section.on('click', '[data-loyalty-action]', function () {
        if (pending || $placeOrder.prop('disabled') || $submitPayment.prop('disabled') || this.disabled) {
            return;
        }
        var action = $(this).attr('data-loyalty-action');
        var data = { action: action, points: $points.val() };
        data[$csrf.attr('name')] = $csrf.val();

        pending = true;
        restoreDisabled = $checkoutButtons.map(function () { return this.disabled; }).get();
        $checkoutButtons.prop('disabled', true);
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
            renderTotals(response.totals);
            summary.updateTotals(response.totals);
            showMessage($section.attr(action === 'apply' ? 'data-applied-message' : 'data-removed-message'), false);
        }).fail(function (xhr) {
            var error = xhr.responseJSON;
            showMessage((error && error.errorMessage) || $section.attr('data-error-message'), true);
        }).always(function () {
            pending = false;
            $checkoutButtons.prop('disabled', function (index) { return restoreDisabled[index]; });
            $section.attr('aria-busy', 'false');
            updateControls();
        });
    });
});
