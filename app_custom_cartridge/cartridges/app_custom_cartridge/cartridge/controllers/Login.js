'use strict';

var server = require('server');
var consentTracking = require('*/cartridge/scripts/middleware/consentTracking');

server.extend(module.superModule);

server.replace('OAuthReentry', server.middleware.get, server.middleware.https, consentTracking.consent, function (req, res, next) {
    var URLUtils = require('dw/web/URLUtils');
    var oauthLoginFlowMgr = require('dw/customer/oauth/OAuthLoginFlowMgr');
    var CustomerMgr = require('dw/customer/CustomerMgr');
    var Transaction = require('dw/system/Transaction');
    var Resource = require('dw/web/Resource');

    var destination = req.session.privacyCache.store.oauthLoginTargetEndPoint;

    var finalizeOAuthLoginResult = oauthLoginFlowMgr.finalizeOAuthLogin();

    if (!finalizeOAuthLoginResult) {
        res.redirect(URLUtils.url('Login-Show'));
        return next();
    }

    var response = finalizeOAuthLoginResult.userInfoResponse.userInfo;
    var oauthProviderID = finalizeOAuthLoginResult.accessTokenResponse.oauthProviderId;

    if (!oauthProviderID || !response) {
        res.render('/error', {
            message: Resource.msg('error.oauth.login.failure', 'login', null)
        });
        return next();
    }

    var externalProfile = JSON.parse(response);

    if (!externalProfile) {
        res.render('/error', {
            message: Resource.msg('error.oauth.login.failure', 'login', null)
        });
        return next();
    }

    var userID = externalProfile.id
        || externalProfile.uid
        || externalProfile.user_id
        || externalProfile.sub;

    if (!userID) {
        res.render('/error', {
            message: Resource.msg('error.oauth.login.failure', 'login', null)
        });
        return next();
    }

    var authenticatedCustomerProfile = CustomerMgr.getExternallyAuthenticatedCustomerProfile(
        oauthProviderID,
        userID
    );

    // Check and link existing customer.
    if (!authenticatedCustomerProfile
        && oauthProviderID === 'SHOPME_Google'
        && externalProfile.email) {

        var existingCustomer = CustomerMgr.getCustomerByLogin(externalProfile.email);

        if (existingCustomer) {
            var linkedProfile = existingCustomer.getExternalProfile(
                oauthProviderID,
                userID
            );

            if (!linkedProfile) {
                // Automatic linking requires previously verified local email ownership.
                if (externalProfile.email_verified !== true
                    && externalProfile.verified_email !== true) {
                    res.render('/error', {
                        message: Resource.msg('error.oauth.login.failure', 'login', null)
                    });
                    return next();
                }

                Transaction.wrap(function () {
                    linkedProfile = existingCustomer.createExternalProfile(
                        oauthProviderID,
                        userID
                    );

                    linkedProfile.setEmail(externalProfile.email);
                });
            }

            authenticatedCustomerProfile = existingCustomer.getProfile();
        }
    }

    if (!authenticatedCustomerProfile) {
        // Create new profile.
        Transaction.wrap(function () {
            var newCustomer = CustomerMgr.createExternallyAuthenticatedCustomer(
                oauthProviderID,
                userID
            );

            authenticatedCustomerProfile = newCustomer.getProfile();

            var firstName;
            var lastName;
            var email;

            if (typeof externalProfile.name === 'object') {
                firstName = externalProfile.name.givenName;
                lastName = externalProfile.name.familyName;
            } else {
                firstName = externalProfile['first-name']
                    || externalProfile.first_name
                    || externalProfile.name;

                lastName = externalProfile['last-name']
                    || externalProfile.last_name
                    || externalProfile.name;
            }

            email = externalProfile['email-address'] || externalProfile.email;

            if (!email) {
                var emails = externalProfile.emails;

                if (emails && emails.length) {
                    email = emails[0].value;
                }
            }

            authenticatedCustomerProfile.setFirstName(firstName);
            authenticatedCustomerProfile.setLastName(lastName);
            authenticatedCustomerProfile.setEmail(email);

            if (oauthProviderID === 'SHOPME_Google' && email) {
                var googleProfile = newCustomer.getExternalProfile(oauthProviderID, userID);
                if (googleProfile) {
                    googleProfile.setEmail(email);
                }
            }
        });
    }

    var credentials = authenticatedCustomerProfile.getCredentials();

    if (credentials.isEnabled()) {
        var loggedInCustomer = Transaction.wrap(function () {
            return CustomerMgr.loginExternallyAuthenticatedCustomer(
                oauthProviderID,
                userID,
                false
            );
        });

        if (!loggedInCustomer) {
            res.render('/error', {
                message: Resource.msg('error.oauth.login.failure', 'login', null)
            });
            return next();
        }

        if (oauthProviderID === 'SHOPME_Google') {
            try {
                var HookMgr = require('dw/system/HookMgr');
                if (HookMgr.hasHook(oauthProviderID)) {
                    HookMgr.callHook(oauthProviderID, 'saveProfile', loggedInCustomer.getProfile(), externalProfile);
                }
            } catch (error) {
                require('dw/system/Logger').warn('Google profile enrichment failed after sign-in.');
            }
        }
    } else {
        res.render('/error', {
            message: Resource.msg('error.oauth.login.failure', 'login', null)
        });
        return next();
    }

    req.session.privacyCache.clear();
    res.redirect(URLUtils.url(destination));

    return next();
});

module.exports = server.exports();