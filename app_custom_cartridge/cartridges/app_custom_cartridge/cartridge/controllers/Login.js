'use strict';

var server = require('server');
var URLUtils = require('dw/web/URLUtils');
var consentTracking = require('*/cartridge/scripts/middleware/consentTracking');
var googleOAuth = require('*/cartridge/scripts/helpers/googleOAuth');

var GOOGLE_FLOW = 'shopmeGoogleOAuthPending';

server.extend(module.superModule);

server.prepend('OAuthLogin', function (req, res, next) {
    this.once('route:Redirect', function () {
        req.session.privacyCache.set(GOOGLE_FLOW, req.querystring.oauthProvider === googleOAuth.providerID);
    });
    return next();
});

server.prepend('OAuthReentry', server.middleware.get, server.middleware.https, function (req, res, next) {
    var privacyCache = req.session.privacyCache;
    if (privacyCache.get(GOOGLE_FLOW) !== true) {
        return next();
    }

    return consentTracking.consent(req, res, function () {
        privacyCache.set(GOOGLE_FLOW, null);

        if (googleOAuth.completeLogin()) {
            privacyCache.clear();
            res.redirect(URLUtils.url('Account-Show'));
        } else {
            res.redirect(URLUtils.https('Login-Show', 'shopmeGoogleError', 'true'));
        }

        return next();
    });
});

server.append('Show', function (req, res, next) {
    res.setViewData({ shopmeGoogleError: req.querystring.shopmeGoogleError === 'true' });
    return next();
});

module.exports = server.exports();
