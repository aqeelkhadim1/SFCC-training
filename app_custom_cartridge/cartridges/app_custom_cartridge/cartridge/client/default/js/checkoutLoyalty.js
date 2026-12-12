'use strict';

/* global $ */

var summary = require('base/checkout/summary');

$(function () {
    var $initialBillingForm = $('#dwfrm_billing');
    if (!$initialBillingForm.length) {
        return;
    }

    var $section = $('[data-checkout-loyalty]');
    var $placeOrder = $('.place-order');
    var $submitPayment = $('.submit-payment');
    var $checkoutButtons = $placeOrder.add($submitPayment);
    var noPaymentUrl = $initialBillingForm.attr('data-no-payment-url');
    var $points = $section.find('[data-loyalty-points]');
    var $csrf = $section.find('[data-loyalty-csrf]');
    var availablePoints = Number($section.attr('data-available-points'));
    var selectedPoints = Number($section.attr('data-selected-points'));
    var checkoutButtonStates = null;
    var billingOnly = false;
    var paymentMethod;

    /**
     * Switch the native billing form between paid checkout and billing-only submission.
     * @param {boolean} covered - server totals show that no card is needed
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
        $paymentControls.prop('disabled', covered).prop('hidden', covered).toggleClass('d-none', covered);
        $('.payment-summary .payment-info-label').closest('.summary-details').toggleClass('d-none', covered);
        var $paymentDetails = $('.payment-details').prop('hidden', covered);
        $billingForm.attr('action', covered ? noPaymentUrl : $billingForm.attr('data-paid-payment-url'))
            .attr('data-no-payment-required', String(covered));
        if (covered) {
            $paymentDetails.empty();
        }

        var modeChanged = covered !== billingOnly;
        billingOnly = covered;

        if (modeChanged && $('#checkout-main').attr('data-checkout-stage') === 'placeOrder') {
            $('.payment-summary .edit-button').trigger('click');
        }
    }

    updatePaymentMode($initialBillingForm.attr('data-no-payment-required') === 'true');

    /**
     * Update the loyalty controls from the last server state.
     */
    function updateControls() {
        var pending = checkoutButtonStates !== null;
        $section.find('[data-loyalty-points], [data-loyalty-action="apply"]').prop('disabled', pending || !availablePoints);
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
     * @param {boolean} [paymentOnly] - preserve loyalty controls while their request is pending
     */
    function renderTotals(totals, paymentOnly) {
        var $storeCreditSummary = $('[data-store-credit-summary]');
        var $loyaltyDiscount = $('[data-loyalty-discount]');
        var $otherDiscount = $('[data-other-order-discount]');
        var credit = totals.storeCredit;
        var covered = credit && credit.remainingValue === 0;
        $storeCreditSummary.prop('hidden', !credit);
        $storeCreditSummary.find('[data-store-credit-applied]').text(credit ? credit.applied : '');
        $storeCreditSummary.find('[data-store-credit-remaining]').text(credit ? credit.remaining : '');
        $storeCreditSummary.find('[data-store-credit-card-due]').prop('hidden', !credit || covered);
        $storeCreditSummary.find('[data-store-credit-full]').prop('hidden', !covered);
        $storeCreditSummary.find('[data-store-credit-balance]').text(covered ? credit.balanceAfterPayment : '');

        $loyaltyDiscount.prop('hidden', !totals.loyaltyDiscount);
        $loyaltyDiscount.find('[data-loyalty-discount-amount]').text(totals.loyaltyDiscount || '');
        var otherDiscount = totals.otherOrderDiscount || totals.orderLevelDiscountTotal;
        var hasOtherDiscount = otherDiscount && otherDiscount.value > 0;
        $otherDiscount.prop('hidden', !hasOtherDiscount);
        $otherDiscount.find('[data-other-order-discount-amount]').text(hasOtherDiscount ? '−' + otherDiscount.formatted : '');

        $('[data-checkout-no-payment-message]').prop('hidden', !totals.noPaymentRequired);
        if (typeof totals.cardPaymentRequired === 'boolean') {
            updatePaymentMode(!totals.cardPaymentRequired);
        }

        if (paymentOnly || !$section.length) {
            return;
        }

        var state = totals.loyalty;
        if (covered && state && !state.selectedPoints) {
            state = null;
        }
        var previousSelection = selectedPoints;
        availablePoints = state ? state.availablePoints : 0;
        selectedPoints = state ? state.selectedPoints : 0;
        $section.prop('hidden', !state);

        if (selectedPoints !== previousSelection) {
            $points.val(selectedPoints || '');
        }
        if (state) {
            $section.find('[data-loyalty-balance]').prop('hidden', availablePoints === null);
            $section.find('[data-loyalty-available]').text(state.remainingPointsFormatted);
            $section.find('[data-loyalty-rate]').text(state.rateLabel);
            $section.find('[data-loyalty-minimum]').text(state.minimumLabel);
            $section.find('[data-loyalty-selection]').prop('hidden', !selectedPoints);
            $section.find('[data-loyalty-selected]').text(selectedPoints);
        }
        updateControls();
    }

    $('body').on('checkout:updateCheckoutView', function (event, data) {
        if (data.csrfToken) {
            $csrf.val(data.csrfToken);
        }
        var previousSelection = selectedPoints;
        renderTotals(data.order.totals, Boolean(checkoutButtonStates));
        if (checkoutButtonStates) {
            return;
        }
        var state = data.order.totals.loyalty;
        if (state && previousSelection && previousSelection !== selectedPoints) {
            showMessage($section.attr('data-changed-message'), true);
        } else if (state && state.availablePoints === null) {
            showMessage($section.attr('data-unavailable-message'), true);
        }
    });

    /**
     * Refresh the native totals and custom summary rows from the same redemption response.
     * @param {Object} response - loyalty redemption response
     */
    function updateRedemptionSummary(response) {
        if (response && response.totals) {
            var $receipt = $($.parseHTML(response.orderSummaryHtml || '')).filter('.checkout-receipt');
            if ($receipt.length) {
                $('#checkout-main .order-total-summary > .checkout-receipt').replaceWith($receipt);
            } else {
                summary.updateTotals(response.totals);
            }
            renderTotals(response.totals);
        }
    }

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
        if (billingOnly && settings.url === noPaymentUrl && response && response.error === false
            && $('#checkout-main').attr('data-checkout-stage') === 'placeOrder') {
            $('html, body').stop(true);
            $placeOrder.trigger('focus');
        }
    });

    // Handle the bubbled event after native checkout has updated the button.
    $document.on('checkout:disableButton checkout:enableButton', function (event, buttons) {
        if (checkoutButtonStates) {
            $checkoutButtons.filter(buttons).each(function () {
                checkoutButtonStates[$checkoutButtons.index(this)] = event.type === 'checkout:disableButton';
                this.disabled = true;
            });
        }
    });

    $section.on('click', '[data-loyalty-action]', function () {
        if (checkoutButtonStates || $placeOrder.prop('disabled') || $submitPayment.prop('disabled') || this.disabled) {
            return;
        }
        var action = $(this).attr('data-loyalty-action');
        var errorMessage = $section.attr('data-error-message');
        var data = { action: action, points: $points.val() };
        data[$csrf.attr('name')] = $csrf.val();

        checkoutButtonStates = $checkoutButtons.map(function () { return this.disabled; }).get();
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
            updateRedemptionSummary(response);
            if (!response || response.error || !response.totals) {
                showMessage(errorMessage, true);
                return;
            }
            showMessage($section.attr(action === 'apply' ? 'data-applied-message' : 'data-removed-message'), false);
        }).fail(function (xhr) {
            var error = xhr.responseJSON;
            updateRedemptionSummary(error);
            showMessage((error && error.errorMessage) || errorMessage, true);
        }).always(function () {
            $checkoutButtons.prop('disabled', function (index) { return checkoutButtonStates[index]; });
            checkoutButtonStates = null;
            $section.attr('aria-busy', 'false');
            updateControls();
        });
    });
});
