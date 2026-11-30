'use strict';

var server = require('server');
// @ts-ignore
server.extend(module.superModule);

var OrderMgr = require('dw/order/OrderMgr');
// @ts-ignore
var wishlistHelpers = require('*/cartridge/scripts/helpers/wishlistHelpers');

/** Auto-remove purchased products from the authenticated customer's wishlist after PlaceOrder. */
server.append('PlaceOrder', function (req, res, next) {
    var viewData = res.getViewData();

    if (!viewData.error && viewData.orderID && req.currentCustomer.profile) {
        var order = OrderMgr.getOrder(viewData.orderID);
        wishlistHelpers.removeOrderedItemsFromWishlist(req.currentCustomer.raw, req, order);
    }

    return next();
});

module.exports = server.exports();
