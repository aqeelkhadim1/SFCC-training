'use strict';

var HTTPClient = require('dw/net/HTTPClient');
var LocalServiceRegistry = require('dw/svc/LocalServiceRegistry');

var USER_INFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

/**
 * Retrieve UserInfo using the token issued by the native OAuth flow.
 * @param {string} accessToken - Google access token for the current request
 * @returns {?Object} Google profile claims
 */
function getProfile(accessToken) {
    var service = LocalServiceRegistry.createService('shopme.google.userinfo', {
        initServiceClient: function () {
            var client = new HTTPClient();
            client.setAllowRedirect(false);
            return client;
        },
        createRequest: function (svc, token) {
            if (svc.configuration.credential.URL !== USER_INFO_URL) {
                throw new Error('Invalid SHOPME Google UserInfo service URL.');
            }

            svc.setAuthentication('NONE');
            svc.setCachingTTL(0);
            svc.setRequestMethod('GET');
            svc.addHeader('Accept', 'application/json');
            svc.addHeader('Authorization', 'Bearer ' + token);
            return null;
        },
        parseResponse: function (svc, client) {
            return client.statusCode === 200 ? JSON.parse(client.text) : null;
        },
        filterLogMessage: function () {
            return '[SHOPME Google UserInfo redacted]';
        }
    });

    var result = service.call(accessToken);
    return result.ok ? result.object : null;
}

module.exports = { getProfile: getProfile };
