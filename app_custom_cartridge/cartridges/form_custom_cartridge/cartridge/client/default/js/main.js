'use strict';

require('base/main');
var processInclude = require('base/util');

function showCartWishlistToast(success, message) {
    if ($('.add-to-wishlist-messages').length === 0) {
        $('body').append('<div class="add-to-wishlist-messages"></div>');
    }
    var $alert = $('<div>', {
        class: 'add-to-wishlist-alert alert text-center ' + (success ? 'alert-success' : 'alert-danger'),
        role: 'alert',
        text: message || ''
    }).appendTo('.add-to-wishlist-messages');

    setTimeout(function () {
        $alert.remove();
        if ($('.add-to-wishlist-messages').children().length === 0) {
            $('.add-to-wishlist-messages').remove();
        }
    }, 2500);
}

function bindMoveToWishlist() {
    $('body').on('click', '.product-move .move', function (e) {
        e.preventDefault();
        var $btn = $(this);
        var $card = $btn.closest('.product-info');
        var url = $btn.attr('href');
        var pid = $btn.data('pid');
        var $optEl = $card.find('.lineItem-options-values').first();
        var optionId = $optEl.data('option-id') || null;
        var optionVal = $optEl.data('value-id') || null;

        if (!url || !pid) {
            return;
        }

        $.spinner().start();
        $.ajax({
            url: url,
            type: 'POST',
            dataType: 'json',
            data: {
                pid: pid,
                optionId: optionId,
                optionVal: optionVal
            }
        }).done(function (data) {
            $.spinner().stop();
            showCartWishlistToast(Boolean(data && data.success), data && data.msg);
            if (data && data.success) {
                var $removeBtn = $card.find('.remove-product').first();
                if ($removeBtn.length) {
                    $('body').trigger('afterRemoveFromCart', {
                        actionUrl: $removeBtn.data('action'),
                        productID: $removeBtn.data('pid'),
                        productName: $removeBtn.data('name'),
                        uuid: $removeBtn.data('uuid')
                    });
                    var removeModalEl = document.getElementById('removeProductModal');
                    if (removeModalEl && window.bootstrap && window.bootstrap.Modal) {
                        setTimeout(function () {
                            window.bootstrap.Modal.getOrCreateInstance(removeModalEl).show();
                        }, 600);
                    }
                }
            }
        }).fail(function (xhr) {
            $.spinner().stop();
            var res = xhr && xhr.responseJSON;
            showCartWishlistToast(false, (res && res.msg) || '');
        });
    });
}

$(document).ready(function () {
    processInclude(require('wishlist/product/wishlistHeart'));
    bindMoveToWishlist();
});
