'use strict';

var server = require('server');
server.extend(module.superModule);

var ProductList = require('dw/customer/ProductList');
var ProductListMgr = require('dw/customer/ProductListMgr');
var URLUtils = require('dw/web/URLUtils');
var csrfProtection = require('*/cartridge/scripts/middleware/csrf');
var productListHelper = require('*/cartridge/scripts/productList/productListHelpers');

/** Ensure a wishlist record exists before rendering Wishlist-Show. */
server.prepend('Show', server.middleware.https, function (req, res, next) {
    productListHelper.getCurrentOrNewList(req.currentCustomer.raw, { type: ProductList.TYPE_WISH_LIST });
    return next();
});

/** Guard public list lookups on MoreList and pass fragment/social/auth context. */
server.prepend('MoreList', function (req, res, next) {
    var publicView = req.querystring.publicView === 'true';
    if (publicView) {
        var list = req.querystring.id ? ProductListMgr.getProductList(req.querystring.id) : null;
        if (!list || !list.public || list.type !== ProductList.TYPE_WISH_LIST) {
            res.redirect(URLUtils.url('Wishlist-Show'));
            return next();
        }
    } else {
        productListHelper.getCurrentOrNewList(req.currentCustomer.raw, { type: ProductList.TYPE_WISH_LIST });
    }

    res.setViewData({
        wishlistFragment: true,
        loggedIn: Boolean(req.currentCustomer.profile),
        socialLinks: publicView || Boolean(req.currentCustomer.profile)
    });
    return next();
});

/** Ensure CSRF token is present for Wishlist-Search form submissions. */
server.prepend('Search', csrfProtection.generateToken, function (req, res, next) {
    return next();
});

/** Replace EditProductListItem so variant and option products update safely without NPEs. */
server.replace('EditProductListItem', function (req, res, next) {
    var ProductMgr = require('dw/catalog/ProductMgr');
    var Transaction = require('dw/system/Transaction');
    var collections = require('*/cartridge/scripts/util/collections');

    var requestUuid = req.form.uuid;
    var newProductId = req.form.pid;
    var requestedQty = parseInt(req.form.quantity, 10) || 1;
    var optionId = req.form.optionId || null;
    var optionVal = req.form.optionVal || null;
    var productList = productListHelper.getList(req.currentCustomer.raw, { type: ProductList.TYPE_WISH_LIST });
    var requestListItem = productList && collections.find(productList.items, function (item) {
        return item.UUID === requestUuid;
    });

    if (!productList || !requestListItem || !newProductId) {
        res.json({ error: true });
        return next();
    }

    var newItemExist = productListHelper.getItemFromList(productList, newProductId);

    try {
        Transaction.wrap(function () {
            var targetItem;

            if (newItemExist && newItemExist.UUID !== requestUuid) {
                productList.removeItem(requestListItem);
                targetItem = newItemExist;
                targetItem.setQuantityValue(requestedQty);
            } else if (newItemExist && newItemExist.UUID === requestUuid) {
                targetItem = newItemExist;
                targetItem.setQuantityValue(requestedQty);
            } else {
                var apiProduct = ProductMgr.getProduct(newProductId);
                if (!apiProduct || apiProduct.master || apiProduct.variationGroup) {
                    throw new Error('Invalid product');
                }
                productList.removeItem(requestListItem);
                targetItem = productList.createProductItem(apiProduct);
                targetItem.setQuantityValue(requestedQty);
            }

            if (targetItem && targetItem.product && targetItem.product.optionProduct && optionId && optionVal) {
                var optionModel = targetItem.product.getOptionModel();
                var option = optionModel.getOption(optionId);
                var selectedOptionVal = option ? optionModel.getOptionValue(option, optionVal) : null;
                if (option && selectedOptionVal) {
                    optionModel.setSelectedOptionValue(option, selectedOptionVal);
                    targetItem.setProductOptionModel(optionModel);
                }
            }
        });
        productListHelper.updateWishlistPrivacyCache(req.currentCustomer.raw, req, {
            type: ProductList.TYPE_WISH_LIST
        });
        res.json({ success: true });
    } catch (e) {
        res.json({ error: true });
    }

    return next();
});

/** Replace plugin GET RemoveList with CSRF-protected POST list deletion and redirect. */
server.replace(
    'RemoveList',
    server.middleware.post,
    server.middleware.https,
    csrfProtection.validateRequest,
    function (req, res, next) {
        var customer = req.currentCustomer.raw;
        var list = productListHelper.getList(customer, { type: ProductList.TYPE_WISH_LIST });
        if (list && list.UUID === req.form.listID) {
            productListHelper.removeList(customer, list, {});
            req.session.privacyCache.set('wishlist', '');
        }
        res.redirect(URLUtils.https('Wishlist-Show'));
        return next();
    }
);

module.exports = server.exports();
