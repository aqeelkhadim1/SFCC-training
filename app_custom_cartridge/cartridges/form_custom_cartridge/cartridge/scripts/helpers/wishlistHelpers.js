'use strict';

var ProductList = require('dw/customer/ProductList');
var ProductMgr = require('dw/catalog/ProductMgr');
var Transaction = require('dw/system/Transaction');
var collections = require('*/cartridge/scripts/util/collections');
var productListHelper = require('*/cartridge/scripts/productList/productListHelpers');

/**
 * Snapshot guest wishlist items into plain JS objects before authentication swaps the session customer.
 *
 * @param {dw.customer.Customer} guestCustomer - Anonymous customer before login/registration
 * @returns {{ list: dw.customer.ProductList|null, items: Array<Object> }} Guest list reference and plain item snapshots
 */
function snapshotGuestWishlist(guestCustomer) {
    var guestList = guestCustomer
        ? productListHelper.getList(guestCustomer, { type: ProductList.TYPE_WISH_LIST })
        : null;
    var items = [];

    if (guestList && guestList.items && guestList.items.length > 0) {
        collections.forEach(guestList.items, function (item) {
            var optionId = null;
            var optionValue = null;
            var optionModel = item.productOptionModel
                || (item.product && item.product.optionProduct ? item.product.getOptionModel() : null);

            if (optionModel && optionModel.options && optionModel.options.length > 0) {
                var option = optionModel.options.iterator().next();
                var selectedVal = option ? optionModel.getSelectedOptionValue(option) : null;
                if (option && selectedVal) {
                    optionId = option.ID;
                    optionValue = selectedVal.ID;
                }
            }

            items.push({
                pid: item.productID,
                qty: item.quantityValue || 1,
                optionId: optionId,
                optionValue: optionValue
            });
        });
    }

    return {
        list: guestList,
        items: items
    };
}

/**
 * Merge snapshotted guest wishlist items into the authenticated customer's wishlist.
 *
 * @param {dw.customer.Customer} authCustomer - Authenticated customer
 * @param {Object} req - Request object
 * @param {Array<Object>} guestItems - Item snapshots captured before authentication
 * @param {dw.customer.ProductList|null} guestList - Original guest ProductList to remove once merged
 */
function mergeGuestWishlistIntoAccount(authCustomer, req, guestItems, guestList) {
    if (!authCustomer) {
        return;
    }

    if (guestItems && guestItems.length > 0) {
        var accountList = productListHelper.getCurrentOrNewList(authCustomer, {
            type: ProductList.TYPE_WISH_LIST
        });

        if (accountList) {
            Transaction.wrap(function () {
                guestItems.forEach(function (snap) {
                    var existing = productListHelper.getItemFromList(accountList, snap.pid);
                    if (!existing) {
                        var apiProduct = ProductMgr.getProduct(snap.pid);
                        if (apiProduct && !apiProduct.variationGroup) {
                            var newItem = accountList.createProductItem(apiProduct);
                            if (apiProduct.optionProduct && snap.optionId && snap.optionValue) {
                                var optModel = apiProduct.getOptionModel();
                                var opt = optModel.getOption(snap.optionId);
                                var optVal = opt ? optModel.getOptionValue(opt, snap.optionValue) : null;
                                if (opt && optVal) {
                                    optModel.setSelectedOptionValue(opt, optVal);
                                    newItem.setProductOptionModel(optModel);
                                }
                            }
                            if (apiProduct.master) {
                                newItem.setPublic(false);
                            }
                            newItem.setQuantityValue(snap.qty || 1);
                        }
                    }
                });
            });
        }
    }

    if (guestList) {
        try {
            productListHelper.removeList(null, guestList, { mergeList: true });
        } catch (e) {
            // Ignore cleanup error if guest list was already removed
        }
    }

    productListHelper.updateWishlistPrivacyCache(authCustomer, req, {
        type: ProductList.TYPE_WISH_LIST
    });
}

/**
 * Remove purchased line items from an authenticated customer's wishlist after order placement.
 *
 * @param {dw.customer.Customer} customer - Customer who placed the order
 * @param {Object} req - Request object
 * @param {dw.order.Order} order - Placed order instance
 */
function removeOrderedItemsFromWishlist(customer, req, order) {
    if (!customer || !customer.authenticated || !order) {
        return;
    }

    var wishlist = productListHelper.getList(customer, { type: ProductList.TYPE_WISH_LIST });
    if (!wishlist || !wishlist.items || wishlist.items.empty) {
        return;
    }

    var purchasedPids = {};
    collections.forEach(order.productLineItems, function (lineItem) {
        if (lineItem.productID) {
            purchasedPids[lineItem.productID] = true;
        }
    });

    var itemsToRemove = [];
    collections.forEach(wishlist.items, function (wlItem) {
        if (purchasedPids[wlItem.productID]) {
            itemsToRemove.push(wlItem);
        }
    });

    if (itemsToRemove.length > 0) {
        Transaction.wrap(function () {
            itemsToRemove.forEach(function (wlItem) {
                wishlist.removeItem(wlItem);
            });
        });
        productListHelper.updateWishlistPrivacyCache(customer, req, {
            type: ProductList.TYPE_WISH_LIST
        });
    }
}

module.exports = {
    snapshotGuestWishlist: snapshotGuestWishlist,
    mergeGuestWishlistIntoAccount: mergeGuestWishlistIntoAccount,
    removeOrderedItemsFromWishlist: removeOrderedItemsFromWishlist
};
