'use strict';

var summaryHelpers = require('base/checkout/summary');

function updateLoyaltySummaryRow(totals) {
    if (!totals) {
        return;
    }

    // Reuse SFRA base checkout summary DOM updates instead of duplicating selectors.
    summaryHelpers.updateTotals(totals);

    var $loyaltyRow = $('.loyalty-discount-row');
    if (totals.loyaltyDiscountTotal && totals.loyaltyDiscountTotal.value > 0) {
        $loyaltyRow.removeClass('d-none');
        $('.loyalty-discount-total').text('- ' + totals.loyaltyDiscountTotal.formatted);
        $('.loyalty-points-label-count').text('(' + Number(totals.loyaltyDiscountTotal.pointsUsed).toFixed(0) + ' pts)');
    } else {
        $loyaltyRow.addClass('d-none');
        $('.loyalty-discount-total').text('-');
        $('.loyalty-points-label-count').text('');
    }
}

function showError($card, message) {
    var $err = $card.find('.loyalty-error-msg');
    var $input = $card.find('.loyalty-points-input');
    if (message) {
        $err.text(message).removeClass('d-none');
        $input.addClass('is-invalid');
    } else {
        $err.text('').addClass('d-none');
        $input.removeClass('is-invalid');
    }
}

/**
 * Validates requested loyalty points on the client before making an AJAX call.
 * Prevents entering/applying more than available balance or order maximum.
 * @param {jQuery} $card - Loyalty card container
 * @param {string|number} rawVal - Input value
 * @param {boolean} allowEmpty - True during live typing when input is cleared
 * @returns {boolean} True if valid
 */
function validatePointsInput($card, rawVal, allowEmpty) {
    var trimmed = $.trim(String(rawVal || ''));
    var $applyBtn = $card.find('.loyalty-apply-btn');

    if (!trimmed) {
        showError($card, allowEmpty ? '' : ($card.data('errInvalid') || 'Please enter valid loyalty points.'));
        $applyBtn.prop('disabled', !allowEmpty);
        return false;
    }

    var pts = Number(trimmed);
    var balance = Math.floor(Number($card.data('balance')) || 0);
    var maxRedeemable = Math.floor(Number($card.data('maxRedeemable')) || 0);

    if (!isFinite(pts) || pts <= 0 || Math.floor(pts) !== pts) {
        showError($card, $card.data('errInvalid') || 'Please enter a valid whole number greater than 0.');
        $applyBtn.prop('disabled', true);
        return false;
    }

    if (pts > balance) {
        var balTpl = $card.data('errBalance') || 'Cannot exceed your available balance ({0} pts).';
        showError($card, balTpl.replace('{0}', balance));
        $applyBtn.prop('disabled', true);
        return false;
    }

    if (pts > maxRedeemable) {
        var ordTpl = $card.data('errOrder') || 'Maximum redeemable for this order is {0} pts.';
        showError($card, ordTpl.replace('{0}', maxRedeemable));
        $applyBtn.prop('disabled', true);
        return false;
    }

    showError($card, '');
    $applyBtn.prop('disabled', false);
    return true;
}

function updateLoyaltyCardState($card, loyalty) {
    if (!$card.length || !loyalty || !loyalty.eligible) {
        return;
    }

    $card.data('balance', loyalty.balance);
    $card.data('maxRedeemable', loyalty.maxRedeemablePoints);
    $card.find('.loyalty-available-balance').text(Number(loyalty.balance).toFixed(0));
    $card.find('.loyalty-points-input').attr('max', Number(loyalty.maxRedeemablePoints).toFixed(0));
    $card.find('.loyalty-apply-btn').prop('disabled', false);
    showError($card, '');

    if (loyalty.applied) {
        var template = $card.data('appliedTemplate') || 'Applied: {0} pts (-{1})';
        var appliedText = template
            .replace('{0}', Number(loyalty.pointsUsed).toFixed(0))
            .replace('{1}', loyalty.formattedDiscount);
        $card.find('.loyalty-applied-text').text(appliedText);
        $card.find('.loyalty-applied-state').removeClass('d-none');
        $card.find('.loyalty-input-state').addClass('d-none');
    } else {
        $card.find('.loyalty-applied-state').addClass('d-none');
        $card.find('.loyalty-input-state').removeClass('d-none');
        $card.find('.loyalty-points-input').val('');
    }
}

function setLoading($card, isLoading) {
    $card.find('button, .loyalty-points-input').prop('disabled', isLoading);
}

function submitLoyaltyAction($card, url, dataPayload) {
    var csrfToken = $card.find('input[name="csrf_token"]').val()
        || $('input[name="csrf_token"]').first().val();

    showError($card, '');
    setLoading($card, true);

    $.ajax({
        url: url,
        type: 'POST',
        dataType: 'json',
        data: $.extend({}, dataPayload, { csrf_token: csrfToken }),
        success: function (resp) {
            setLoading($card, false);
            if (resp.csrfToken) {
                $("input[name*='csrf_token']").val(resp.csrfToken);
            }
            if (resp.order && resp.order.totals) {
                updateLoyaltySummaryRow(resp.order.totals);
            }
            if (resp.loyalty) {
                updateLoyaltyCardState($card, resp.loyalty);
            }
        },
        error: function (xhr) {
            setLoading($card, false);
            var resp = xhr.responseJSON || {};
            if (resp.csrfToken) {
                $("input[name*='csrf_token']").val(resp.csrfToken);
            }
            showError($card, resp.errorMessage || 'Unable to update loyalty points.');
        }
    });
}

$(function () {
    var $card = $('.loyalty-points-card');
    if (!$card.length) {
        return;
    }

    $card.on('input change', '.loyalty-points-input', function () {
        validatePointsInput($card, $(this).val(), true);
    });

    $card.on('keydown', '.loyalty-points-input', function (e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            $card.find('.loyalty-apply-btn').trigger('click');
        }
    });

    $card.on('click', '.loyalty-use-max-btn', function () {
        var maxPts = Math.floor(Number($card.data('maxRedeemable')) || 0);
        if (maxPts > 0) {
            $card.find('.loyalty-points-input').val(maxPts);
            validatePointsInput($card, maxPts, false);
        }
    });

    $card.on('click', '.loyalty-apply-btn', function () {
        var rawPoints = $card.find('.loyalty-points-input').val();
        if (!validatePointsInput($card, rawPoints, false)) {
            return;
        }
        submitLoyaltyAction($card, $card.data('applyUrl'), { points: rawPoints });
    });

    $card.on('click', '.loyalty-remove-btn', function () {
        submitLoyaltyAction($card, $card.data('removeUrl'), {});
    });

    // Keep loyalty summary row synchronized when shipping/payment AJAX updates totals.
    $(document).ajaxSuccess(function (event, xhr, settings) {
        if (!settings || !settings.url || settings.url.indexOf('CheckoutServices-') === -1) {
            return;
        }
        if (settings.url.indexOf('ApplyLoyaltyPoints') !== -1
            || settings.url.indexOf('RemoveLoyaltyPoints') !== -1) {
            return;
        }
        var resp = xhr && xhr.responseJSON;
        if (resp && resp.order && resp.order.totals) {
            updateLoyaltySummaryRow(resp.order.totals);
        }
    });
});
