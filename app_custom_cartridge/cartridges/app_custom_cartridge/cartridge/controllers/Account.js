'use strict';

/**
 * @namespace Account
 */

var server = require('server');
var storeCredit = require('*/cartridge/scripts/helpers/storeCredit');
// SFCC resolves superModule dynamically; TypeScript cannot resolve its virtual module ID.
// @ts-ignore
server.extend(module.superModule);

/**
 * Validates custom registration fields before the base registration handler.
 */
server.prepend('SubmitRegistration', function (req, res, next) {
    // SFCC resolves the cartridge wildcard alias at runtime.
    // @ts-ignore
    var registrationHelper = require('*/cartridge/scripts/helpers/registrationHelper');
    // SFRA exposes getForm at runtime, but some editor typings omit it.
    var registrationForm = server.forms['getForm']('profile'); // eslint-disable-line dot-notation
    var customValues = registrationHelper.validateRegistrationForm(registrationForm);

    res.setViewData(customValues);
    return next();
});

/**
 * Persists custom attributes after the base handler creates the customer.
 */
server.append('SubmitRegistration', function (req, res, next) {
    // SFCC resolves the cartridge wildcard alias at runtime.
    // @ts-ignore
    var registrationHelper = require('*/cartridge/scripts/helpers/registrationHelper');

    this.on('route:BeforeComplete', function (innerReq, innerRes) {
        // SFCC resolves the cartridge wildcard alias at runtime.
        // @ts-ignore
        var recentlyViewedHelper = require('*/cartridge/scripts/helpers/recentlyViewedHelper');
        var viewData = innerRes.getViewData();

        if (viewData && viewData.authenticatedCustomer) {
            registrationHelper.saveProfileAttributes(
                viewData.authenticatedCustomer,
                viewData.customDob,
                viewData.customPhone
            );
            recentlyViewedHelper.mergeOnLogin(viewData.authenticatedCustomer);
            storeCredit.refreshBalance(viewData.authenticatedCustomer);
        }
    });

    return next();
});

/**
 * Adds the formatted date of birth and the customer balances to the account dashboard.
 */
server.append('Show', function (req, res, next) {
    // SFCC resolves the cartridge wildcard alias at runtime.
    // @ts-ignore
    var registrationHelper = require('*/cartridge/scripts/helpers/registrationHelper');
    var viewData = res.getViewData();
    var profile = req.currentCustomer.raw && req.currentCustomer.raw.profile;

    if (profile && viewData && viewData.account && viewData.account.profile && profile.custom.dateOfBirth) {
        viewData.account.profile.dateOfBirth = registrationHelper.formatDate(profile.custom.dateOfBirth);
    }

    var profileDefinition = profile && profile.describe();
    if (profileDefinition && profileDefinition.getCustomAttributeDefinition('loyaltyPointsBalance')) {
        res.setViewData({
            loyaltyPointsBalance: Number(profile.custom.loyaltyPointsBalance || 0).toFixed(0)
        });
    }

    if (profileDefinition && profileDefinition.getCustomAttributeDefinition('storeCreditBalance')) {
        var formatting = require('*/cartridge/scripts/util/formatting');
        var currencyCode = require('dw/system/Site').getCurrent().getDefaultCurrency();

        res.setViewData({
            storeCreditBalance: formatting.formatCurrency(profile.custom.storeCreditBalance || 0, currencyCode)
        });
    }

    return next();
});

server.append('Login', function (req, res, next) {
    // SFCC resolves the cartridge wildcard alias at runtime.
    // @ts-ignore
    var recentlyViewedHelper = require('*/cartridge/scripts/helpers/recentlyViewedHelper');
    var authenticatedCustomer = res.getViewData().authenticatedCustomer;
    recentlyViewedHelper.mergeOnLogin(authenticatedCustomer);
    storeCredit.refreshBalance(authenticatedCustomer);
    return next();
});

module.exports = server.exports();
