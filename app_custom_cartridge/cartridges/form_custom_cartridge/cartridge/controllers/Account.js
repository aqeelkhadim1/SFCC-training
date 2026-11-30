'use strict';

/**
 * @namespace Account
 */

var server = require('server');
// @ts-ignore
server.extend(module.superModule);

// @ts-ignore
var csrfProtection = require('*/cartridge/scripts/middleware/csrf');
var ProductList = require('dw/customer/ProductList');
var Resource = require('dw/web/Resource');
var Transaction = require('dw/system/Transaction');
// @ts-ignore
var productListHelper = require('*/cartridge/scripts/productList/productListHelpers');
// @ts-ignore
var wishlistHelpers = require('*/cartridge/scripts/helpers/wishlistHelpers');
// @ts-ignore
var registrationValidationHelper = require('../scripts/helpers/registrationValidationHelper');
// @ts-ignore
var recentlyViewedHelper = require('*/cartridge/scripts/helpers/recentlyViewedHelper');

/**
 * Invalidates a form field, sets its localized error message, and invalidates the base form element.
 *
 * @param {Object} form - The SFRA form object
 * @param {Object} field - The form field to invalidate
 * @param {string} resourceKey - The error resource bundle key
 * @param {Object} [fieldBase] - The underlying base form element (optional)
 */
function invalidateField(form, field, resourceKey, fieldBase) {
    field.valid = false;
    field.error = Resource.msg(resourceKey, 'forms', null);
    form.valid = false;
    if (fieldBase && typeof fieldBase.invalidateFormElement === 'function') {
        fieldBase.invalidateFormElement();
    }
}

server.prepend('Login', function (req, res, next) {
    var snapshot = wishlistHelpers.snapshotGuestWishlist(req.currentCustomer.raw);
    res.setViewData({
        guestWishlistSnapshot: snapshot.items,
        guestWishlistList: snapshot.list
    });
    return next();
});

/**
 * Account-SubmitRegistration : Prepend middleware to capture guest wishlist and enforce
 * server-side validation for Date of Birth and Phone Number.
 */
server.prepend(
    'SubmitRegistration',
    server.middleware.https,
    csrfProtection.validateAjaxRequest,
    function (req, res, next) {
        var snapshot = wishlistHelpers.snapshotGuestWishlist(req.currentCustomer.raw);
        // eslint-disable-next-line dot-notation
        var registrationForm = server.forms['getForm']('profile');
        var customer = registrationForm.customer;
        var baseCustomer = registrationForm.base && registrationForm.base.customer;

        var dobField = customer.dateofbirth;
        var phoneField = customer.phone;
        var dob = dobField.value ? dobField.value.trim() : '';
        var phone = phoneField.value ? phoneField.value.trim() : '';

        if (!dob) {
            invalidateField(registrationForm, dobField, 'error.message.required.dob', baseCustomer && baseCustomer.dateofbirth);
        } else if (!registrationValidationHelper.isValidDob(dob)) {
            invalidateField(registrationForm, dobField, 'error.message.invalid.dob', baseCustomer && baseCustomer.dateofbirth);
        }

        if (!phone) {
            invalidateField(registrationForm, phoneField, 'error.message.required.phone', baseCustomer && baseCustomer.phone);
        } else if (!registrationValidationHelper.isValidPhone(phone)) {
            invalidateField(registrationForm, phoneField, 'error.message.invalid.phone', baseCustomer && baseCustomer.phone);
        }

        if (!registrationForm.valid) {
            // @ts-ignore
            var formErrors = require('*/cartridge/scripts/formErrors');
            res.json({
                fields: formErrors.getFormErrors(registrationForm)
            });
            this.emit('route:Complete', req, res);
            return;
        }

        res.setViewData({
            customDob: dob,
            customPhone: phone,
            guestWishlistSnapshot: snapshot.items,
            guestWishlistList: snapshot.list
        });

        return next();
    }
);

/**
 * Account-SubmitRegistration : Append middleware to persist custom profile fields,
 * merge Recently Viewed history, and merge guest wishlist into the new account.
 */
server.append('SubmitRegistration', function (req, res, next) {
    this.on('route:BeforeComplete', function (innerReq, innerRes) { // eslint-disable-line no-shadow
        var viewData = innerRes.getViewData();

        if (viewData && viewData.authenticatedCustomer) {
            var dobDate = registrationValidationHelper.parseDobToDate(viewData.customDob);
            var phoneValue = viewData.customPhone;

            if (dobDate && phoneValue && registrationValidationHelper.isValidPhone(phoneValue)) {
                var profile = viewData.authenticatedCustomer.getProfile();

                if (profile) {
                    var customerProfile = profile;
                    Transaction.wrap(function () {
                        customerProfile.custom.dateOfBirth = dobDate;
                        customerProfile.setBirthday(dobDate);
                        customerProfile.custom.phoneNumber = phoneValue;
                        customerProfile.phoneHome = phoneValue;
                    });
                }
            }

            recentlyViewedHelper.mergeOnLogin(innerReq, innerRes, viewData.authenticatedCustomer);
            wishlistHelpers.mergeGuestWishlistIntoAccount(
                viewData.authenticatedCustomer,
                innerReq,
                viewData.guestWishlistSnapshot,
                viewData.guestWishlistList
            );
        }
    });

    return next();
});

/**
 * Account-Login : Append middleware to merge guest Recently Viewed Products cookie
 * and guest wishlist items into the authenticated customer's account.
 */
server.append('Login', function (req, res, next) {
    this.on('route:BeforeComplete', function (innerReq, innerRes) { // eslint-disable-line no-shadow
        var viewData = innerRes.getViewData();

        if (viewData && viewData.authenticatedCustomer) {
            recentlyViewedHelper.mergeOnLogin(innerReq, innerRes, viewData.authenticatedCustomer);
            wishlistHelpers.mergeGuestWishlistIntoAccount(
                viewData.authenticatedCustomer,
                innerReq,
                viewData.guestWishlistSnapshot,
                viewData.guestWishlistList
            );
        }
    });

    return next();
});

/**
 * Account-Show : Append middleware to expose Date of Birth and Account Wishlist preview.
 */
server.append('Show', function (req, res, next) {
    var viewData = res.getViewData();

    if (viewData && viewData.account && viewData.account.profile && req.currentCustomer.raw && req.currentCustomer.raw.profile) {
        var rawProfile = req.currentCustomer.raw.profile;
        if (rawProfile.custom && rawProfile.custom.dateOfBirth) {
            var dob = rawProfile.custom.dateOfBirth;
            if (dob instanceof Date) {
                viewData.account.profile.dateOfBirth = registrationValidationHelper.formatCalendarDate(dob, 'dd-MM-yyyy');
            } else {
                viewData.account.profile.dateOfBirth = dob.toString();
            }
        }
    }

    if (viewData && viewData.account && !viewData.account.wishlist && req.currentCustomer.raw) {
        // @ts-ignore
        var wishListAccount = require('*/cartridge/models/account/wishListAccount');
        var apiWishList = productListHelper.getCurrentOrNewList(req.currentCustomer.raw, {
            type: ProductList.TYPE_WISH_LIST
        });
        wishListAccount(viewData.account, apiWishList);
        res.setViewData({
            account: viewData.account,
            socialLinks: true,
            wishlist: { UUID: apiWishList.ID }
        });
    }

    return next();
});

module.exports = server.exports();
