'use strict';

var CustomerMgr = require('dw/customer/CustomerMgr');
var Logger = require('dw/system/Logger').getLogger('shopme', 'googleOAuth');
var OAuthLoginFlowMgr = require('dw/customer/oauth/OAuthLoginFlowMgr');
var Transaction = require('dw/system/Transaction');
var googleUserInfo = require('*/cartridge/scripts/services/googleUserInfo');

var PROVIDER_ID = 'SHOPME_Google';

/**
 * Check for an existing profile with the verified Google email.
 * @param {string} email - Google profile email
 * @returns {boolean} whether a customer uses the email
 */
function emailInUse(email) {
    if (CustomerMgr.getCustomerByLogin(email)) {
        return true;
    }

    var normalizedEmail = email.toLowerCase();
    var profiles = CustomerMgr.searchProfiles('email ILIKE {0}', null, email);
    try {
        while (profiles.hasNext()) {
            var profileEmail = profiles.next().email;
            if (profileEmail && profileEmail.toLowerCase() === normalizedEmail) {
                return true;
            }
        }
    } finally {
        profiles.close();
    }

    return false;
}

/**
 * Create a profile for a Google identity with a verified email.
 * @param {Object} identity - authenticated Google UserInfo claims
 * @returns {?dw.customer.Profile} profile available for sign-in
 */
function createProfile(identity) {
    var email = typeof identity.email === 'string' ? identity.email.trim() : '';
    if (!email || identity.email_verified !== true || emailInUse(email)
        || CustomerMgr.getExternallyAuthenticatedCustomerProfile('Google', identity.sub)) {
        return null;
    }

    var customer = CustomerMgr.createExternallyAuthenticatedCustomer(PROVIDER_ID, identity.sub);
    var profile = customer && customer.getProfile();
    // SFCC can return a profile created by another callback for the same identity.
    if (profile && !profile.email && profile.getCredentials().isEnabled()) {
        profile.setEmail(email);
        if (typeof identity.given_name === 'string') {
            profile.setFirstName(identity.given_name);
        }
        if (typeof identity.family_name === 'string') {
            profile.setLastName(identity.family_name);
        }
    }

    return profile;
}

/**
 * Exchange the current OAuth authorization code and sign in to the Google identity.
 * @returns {boolean} whether SFCC authenticated the shopper
 */
function completeLogin() {
    try {
        var token = OAuthLoginFlowMgr.obtainAccessToken();
        if (!token || token.errorStatus || token.oauthProviderId !== PROVIDER_ID || !token.accessToken) {
            return false;
        }

        var identity = googleUserInfo.getProfile(token.accessToken);
        if (!identity || typeof identity.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(identity.sub)) {
            return false;
        }

        return Transaction.wrap(function () {
            var profile = CustomerMgr.getExternallyAuthenticatedCustomerProfile(PROVIDER_ID, identity.sub)
                || createProfile(identity);
            if (!profile || !profile.getCredentials().isEnabled()) {
                return false;
            }

            if (!CustomerMgr.loginExternallyAuthenticatedCustomer(PROVIDER_ID, identity.sub, false)) {
                throw new Error('SFCC declined Google sign-in.');
            }

            return true;
        });
    } catch (error) {
        Logger.warn('SHOPME Google sign-in could not be completed.');
        return false;
    }
}

module.exports = {
    providerID: PROVIDER_ID,
    completeLogin: completeLogin
};
