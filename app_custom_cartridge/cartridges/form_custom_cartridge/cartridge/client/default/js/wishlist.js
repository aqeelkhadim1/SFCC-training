'use strict';

var processInclude = require('base/util');
var product = require('base/product/base');
var wishlistPlugin = require('wishlist/wishlist/wishlist');

function showToast(success, message) {
    var $box = $('<div>', { class: 'add-to-wishlist-messages' }).appendTo('body');
    $('<div>', {
        class: 'add-to-wishlist-alert alert text-center ' + (success ? 'alert-success' : 'alert-danger'),
        role: 'alert',
        text: message || ''
    }).appendTo($box);
    setTimeout(function () { $box.remove(); }, 3000);
}

function bindItemVisibilityToggle() {
    $('body').on('change', '.js-wishlist-item-visibility', function () {
        var $cb = $(this);
        var prev = !this.checked;
        $cb.prop('disabled', true);

        $.ajax({
            url: $cb.data('url'),
            type: 'POST',
            dataType: 'json',
            data: { itemID: $cb.data('id'), listID: $cb.data('list-id') }
        }).done(function (res) {
            var ok = Boolean(res && res.success);
            if (!ok) { $cb.prop('checked', prev); }
            showToast(ok, (res && res.msg) || $cb.data('error-msg'));
        }).fail(function (xhr) {
            $cb.prop('checked', prev);
            var res = xhr && xhr.responseJSON;
            showToast(false, (res && res.msg) || $cb.data('error-msg'));
        }).always(function () {
            $cb.prop('disabled', false);
        });
    });
}

function closeEditWishlistModal() {
    var modalEl = document.getElementById('editWishlistProductModal');
    if (modalEl && window.bootstrap && window.bootstrap.Modal) {
        var bsModal = window.bootstrap.Modal.getInstance(modalEl);
        if (bsModal) {
            bsModal.hide();
            bsModal.dispose();
        }
    }
    $('#editWishlistProductModal').remove();
    $('.modal-backdrop').remove();
    $('body').removeClass('modal-open').css({ overflow: '', paddingRight: '' });
}

function reloadWishlistItems() {
    var $meta = $('.wishlistItemCardsData');
    var pageNumber = parseInt($meta.data('page-number'), 10) || 1;
    $.ajax({
        url: $meta.data('href'),
        method: 'GET',
        data: {
            pageNumber: pageNumber,
            publicView: $meta.data('public-view'),
            id: $meta.data('uuid')
        }
    }).done(function (html) {
        $('.wishlistItemCards').empty().append(html);
    }).always(function () {
        $.spinner().stop();
    });
}

function bindEditModalAndUpdate() {
    $('body').on('product:afterAttributeSelect', function (e, response) {
        var $modal = $('#editWishlistProductModal');
        if ($modal.length && response && response.data && response.data.product) {
            var newPid = response.data.product.id;
            $modal.find('.product-quickview').data('pid', newPid).attr('data-pid', newPid);
            $modal.find('.btn-update-wishlist-product').data('pid', newPid).attr('data-pid', newPid);
        }
    });

    $('body').on('product:updateAddToCart', function (e, response) {
        var $modal = $('#editWishlistProductModal');
        if ($modal.length && response && response.product) {
            var isDisabled = !response.product.readyToOrder || !response.product.available;
            $modal.find('.btn-update-wishlist-product').prop('disabled', isDisabled);
        }
    });

    $('body').on('product:updateAvailability', function (e, response) {
        var $modal = $('#editWishlistProductModal');
        if ($modal.length && response && response.product) {
            $modal.find('.global-availability')
                .data('ready-to-order', response.product.readyToOrder)
                .data('available', response.product.available)
                .find('.availability-msg')
                .empty()
                .html(response.message);
        }
    });

    $('body').off('click', '.btn-update-wishlist-product');
    $('body').on('click', '.btn-update-wishlist-product', function (e) {
        e.preventDefault();
        var $btn = $(this);
        var $modal = $('#editWishlistProductModal');
        var $urlInput = $btn.closest('.wishlist-item-update-button-block').find('.update-wishlist-url');
        var updateUrl = $urlInput.val();
        var uuid = $urlInput.data('uuid');
        var pid = $modal.find('.product-quickview').data('pid') || $btn.data('pid');
        var quantity = parseInt($modal.find('.quantity-select:visible').first().val() || $modal.find('.quantity-select').first().val(), 10) || 1;
        var optionId = $modal.find('.product-option').attr('data-option-id') || '';
        var optionVal = $modal.find('.options-select option:selected').attr('data-value-id') || '';

        if (!updateUrl || !uuid || !pid) {
            return;
        }

        $modal.spinner().start();
        $.ajax({
            url: updateUrl,
            type: 'POST',
            dataType: 'json',
            data: {
                uuid: uuid,
                pid: pid,
                quantity: quantity,
                optionId: optionId,
                optionVal: optionVal
            }
        }).done(function (res) {
            $modal.spinner().stop();
            closeEditWishlistModal();
            if (res && res.success) {
                $.spinner().start();
                reloadWishlistItems();
            } else {
                showToast(false, $btn.data('error-msg'));
            }
        }).fail(function () {
            $modal.spinner().stop();
            closeEditWishlistModal();
            showToast(false, $btn.data('error-msg'));
        });
    });
}

function bindBootstrap5ModalAdapter() {
    var activeModal = null;

    $('body').on('show.bs.modal', '#editWishlistProductModal', function () {
        var $dialog = $(this);
        $dialog.find('.modal-dialog').addClass('modal-lg');
        $dialog.find('.modal-footer').addClass('row align-items-end w-100 mx-0');
        $dialog.find('[data-dismiss="modal"]').attr('data-bs-dismiss', 'modal');
        $dialog.find('.sr-only').addClass('visually-hidden');
        $dialog.find('.close').addClass('btn-close ms-auto').find('[aria-hidden="true"]').addClass('d-none');

        var bsModal = window.bootstrap && window.bootstrap.Modal
            ? window.bootstrap.Modal.getOrCreateInstance(this)
            : null;
        if (bsModal) {
            activeModal = { el: this, instance: bsModal };
            $dialog.one('hidden.bs.modal', function () {
                bsModal.dispose();
                activeModal = null;
            });
        }
    });

    $(document).ajaxComplete(function () {
        if (activeModal && !document.body.contains(activeModal.el)) {
            activeModal.instance.hide();
            activeModal.instance.dispose();
            activeModal = null;
            $('body').removeClass('modal-open').css({ overflow: '', paddingRight: '' });
        }
        if ($('.js-wishlist-empty-btn').length) {
            $('.js-wishlist-empty-btn').toggleClass('d-none', $('.wishlist-item-card').length === 0);
        }
    });
}

$(document).ready(function () {
    processInclude(wishlistPlugin);
    bindItemVisibilityToggle();
    bindEditModalAndUpdate();
    bindBootstrap5ModalAdapter();
    product.selectAttribute();
    product.colorAttribute();
    product.availability();
});
