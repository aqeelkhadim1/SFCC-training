'use strict';

var server = require('server');

server.extend(module.superModule);

server.append('Begin', function (req, res, next) {
    var order = res.getViewData().order;
    res.setViewData({ loyalty: order && order.totals ? order.totals.loyalty : null });
    return next();
});

module.exports = server.exports();
