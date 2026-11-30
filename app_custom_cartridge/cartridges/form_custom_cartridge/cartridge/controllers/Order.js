'use strict';

var server = require('server');
// @ts-ignore
server.extend(module.superModule);

var CustomerMgr = require('dw/customer/CustomerMgr');
var OrderMgr = require('dw/order/OrderMgr');
// @ts-ignore
var wishlistHelpers = require('*/cartridge/scripts/helpers/wishlistHelpers');

/** Snapshot guest wishlist before order-confirmation account creation. */
server.prepend('CreateAccount', function (req, res, next) {
    var snapshot = wishlistHelpers.snapshotGuestWishlist(req.currentCustomer.raw);
    res.setViewData({
        guestWishlistSnapshot: snapshot.items,
        guestWishlistList: snapshot.list
    });
    return next();
});

/** Merge guest wishlist into newly created customer account after order confirmation. */
server.append('CreateAccount', function (req, res, next) {
    this.on('route:BeforeComplete', function (innerReq, innerRes) { // eslint-disable-line no-shadow
        var viewData = innerRes.getViewData();
        var order = viewData.orderID ? OrderMgr.getOrder(viewData.orderID) : null;
        if (viewData.success && order && order.customerEmail) {
            var newCustomer = CustomerMgr.getCustomerByLogin(order.customerEmail);
            wishlistHelpers.mergeGuestWishlistIntoAccount(
                newCustomer,
                innerReq,
                viewData.guestWishlistSnapshot,
                viewData.guestWishlistList
            );
        }
    });
    return next();
});

module.exports = server.exports();
