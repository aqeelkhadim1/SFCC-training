'use strict';

var LocalServiceRegistry = require('dw/svc/LocalServiceRegistry');

var storeCreditService = LocalServiceRegistry.createService('store.credit.mock', {
    createRequest: function (svc) {
        svc.setRequestMethod('POST');
        svc.addHeader('Content-Type', 'application/json');
        return '{}';
    },

    mockCall: function () {
        return {
            statusCode: 200,
            statusMessage: 'OK',
            text: JSON.stringify({ amount: Math.floor(Math.random() * 451) + 50 })
        };
    },

    parseResponse: function (svc, response) {
        return JSON.parse(response.text);
    }
}).setMock();

module.exports = storeCreditService;
