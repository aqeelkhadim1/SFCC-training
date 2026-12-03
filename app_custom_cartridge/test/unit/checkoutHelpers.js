'use strict';

var assert = require('assert');
var fs = require('fs');
var vm = require('vm');
var proxyquire = require('proxyquire').noCallThru();

var checkoutPath = '../../cartridges/app_custom_cartridge/cartridge/scripts/checkout/checkoutHelpers';
var loyaltyPath = '../../cartridges/app_custom_cartridge/cartridge/scripts/helpers/loyalty';
var baseControllerPath = '../../../storefront-reference-architecture-master/cartridges/app_storefront_base/cartridge/controllers/CheckoutServices';

var Order = {
    ORDER_STATUS_CREATED: 0,
    ORDER_STATUS_OPEN: 3,
    ORDER_STATUS_FAILED: 8,
    CONFIRMATION_STATUS_CONFIRMED: 2,
    CONFIRMATION_STATUS_NOTCONFIRMED: 0,
    EXPORT_STATUS_READY: 1
};

function status(error) {
    return { isError: function () { return error; } };
}

function money(amount) {
    return {
        available: true,
        currencyCode: 'USD',
        subtract: function (other) { return money(amount - other.value); },
        compareTo: function (other) { return amount - other.value; },
        decimalValue: {
            multiply: function (rate) {
                return { get: function () { return amount * rate; } };
            }
        },
        value: amount
    };
}

function adjustmentCollection(items) {
    return {
        iterator: function () {
            var index = 0;
            return {
                hasNext: function () { return index < items.length; },
                next: function () { return items[index++]; }
            };
        }
    };
}

function redemptionAdjustment(amount) {
    return {
        promotionID: 'LOYALTY_DISCOUNT',
        isCustom: function () { return true; },
        basePrice: money(-amount),
        netPrice: money(-amount)
    };
}

function createOrder(orderNo, merchandise, wrappingId, wrappingFee) {
    return {
        orderNo: orderNo,
        customerNo: 'C1',
        status: { value: Order.ORDER_STATUS_CREATED },
        custom: {},
        adjustments: [],
        getPriceAdjustments: function () { return adjustmentCollection(this.adjustments); },
        getAdjustedMerchandizeTotalNetPrice: function () {
            return money(this.adjustments.reduce(function (amount, adjustment) {
                return amount + adjustment.netPrice.value;
            }, merchandise));
        },
        getPriceAdjustmentByPromotionID: function (id) {
            return id === wrappingId ? { netPrice: money(wrappingFee) } : null;
        },
        setStatus: function (value) { this.status.value = value; },
        setConfirmationStatus: function (value) { this.confirmationStatus = value; },
        setExportStatus: function (value) { this.exportStatus = value; }
    };
}

describe('Checkout loyalty placement', function () {
    var shopper;
    var preferences;
    var order;
    var checkoutHelpers;
    var baseHelpers;
    var orderMgr;
    var failCalls;
    var placementCalls;
    var nativeCalls;
    var onCommit;
    var request;

    function setupRedemption() {
        shopper.profile.custom = {
            loyaltyPointsBalance: 150,
            loyaltyPointsHistory: '[{"orderId":"ORD-001","earnedPoints":100,"usedPoints":0},{"orderId":"ORD-002","earnedPoints":50,"usedPoints":0}]'
        };
        var basket = createOrder('BASKET', 100);
        basket.UUID = 'basket-id';
        basket.defaultShipment = { shippingAddress: {} };
        basket.billingAddress = {};
        basket.custom.loyaltyPointsToRedeem = 120;
        basket.adjustments.push(redemptionAdjustment(12));
        order = createOrder('ORD-003', 100);
        order.adjustments.push(redemptionAdjustment(12));
        return basket;
    }

    function createRedemptionOrder(basket) {
        checkoutHelpers.captureRedemption(basket);
        assert.strictEqual(checkoutHelpers.validatePayment({ currentCustomer: { raw: shopper } }, basket).error, false);
        assert.strictEqual(checkoutHelpers.createOrder(basket), order);
    }

    function loadCheckoutHelpers() {
        var loyalty = proxyquire(loyaltyPath, {
            'dw/value/Money': money,
            'dw/system/System': {
                DEVELOPMENT_SYSTEM: 0,
                getInstanceType: function () { return 0; }
            },
            'dw/system/Site': {
                getCurrent: function () {
                    return { getCustomPreferenceValue: function (name) { return preferences[name]; } };
                }
            }
        });

        // module.superModule and the storefront customer are provided by SFCC at runtime.
        var dependencies = {
            'dw/system/Logger': { error: function () {} },
            'dw/order/Order': Order,
            'dw/order/OrderMgr': orderMgr,
            'dw/system/Transaction': {
                wrap: function (callback) {
                    var profileBefore = Object.assign({}, shopper.profile.custom);
                    var orderBefore = {
                        status: { value: order.status.value },
                        custom: Object.assign({}, order.custom),
                        confirmationStatus: order.confirmationStatus,
                        exportStatus: order.exportStatus
                    };
                    try {
                        var result = callback();
                        if (onCommit) {
                            var commit = onCommit;
                            onCommit = null;
                            commit();
                        }
                        return result;
                    } catch (e) {
                        Object.assign(order, orderBefore);
                        shopper.profile.custom = e.committedProfile || profileBefore;
                        throw e;
                    }
                }
            },
            '*/cartridge/scripts/helpers/loyalty': loyalty
        };
        var runtimeModule = { exports: {}, superModule: baseHelpers };
        vm.runInNewContext(fs.readFileSync(require.resolve(checkoutPath), 'utf8'), {
            module: runtimeModule,
            customer: shopper,
            request: request,
            require: function (name) {
                assert(dependencies[name], 'Unexpected dependency: ' + name);
                return dependencies[name];
            }
        }, { filename: require.resolve(checkoutPath) });
        return runtimeModule.exports;
    }

    beforeEach(function () {
        shopper = { authenticated: true, registered: true, profile: { customerNo: 'C1', custom: {} } };
        preferences = {
            enableLoyaltyProgram: true,
            loyaltyPointsEarningRate: 1,
            loyaltyPointsRedemptionRate: 10,
            minimumLoyaltyPointsRedemption: 10
        };
        order = createOrder('000001', 100);
        placementCalls = 0;
        nativeCalls = 0;
        failCalls = 0;
        onCommit = null;
        request = { custom: {} };
        baseHelpers = {
            createOrder: function () { return order; },
            validatePayment: function () { return { error: false }; },
            placeOrder: function () {
                nativeCalls++;
                return { error: false };
            }
        };
        orderMgr = {
            placeOrder: function (target) {
                placementCalls++;
                target.setStatus(Order.ORDER_STATUS_OPEN);
                return status(false);
            },
            failOrder: function (target, reopenBasket) {
                assert.strictEqual(reopenBasket, true);
                assert.strictEqual(target.status.value, Order.ORDER_STATUS_CREATED);
                failCalls++;
                target.setStatus(Order.ORDER_STATUS_FAILED);
                return status(false);
            }
        };
        checkoutHelpers = loadCheckoutHelpers();
    });

    it('places the first order and commits profile, order and native statuses together', function () {
        onCommit = function () {
            assert.strictEqual(order.status.value, Order.ORDER_STATUS_OPEN);
            assert.strictEqual(shopper.profile.custom.loyaltyPointsBalance, 100);
            assert.deepStrictEqual(order.custom, {
                loyaltyPointsEarned: 100, loyaltyPointsRedeemed: 0, loyaltyDiscountAmount: 0
            });
            assert.strictEqual(order.confirmationStatus, Order.CONFIRMATION_STATUS_CONFIRMED);
            assert.strictEqual(order.exportStatus, Order.EXPORT_STATUS_READY);
        };

        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, false);
        assert.deepStrictEqual(JSON.parse(shopper.profile.custom.loyaltyPointsHistory), [
            { orderId: '000001', earnedPoints: 100, usedPoints: 0 }
        ]);
        assert.strictEqual(placementCalls, 1);
        assert.strictEqual(nativeCalls, 0);
        assert.strictEqual(checkoutHelpers.createOrder(createOrder('BASKET', 100)), order);
    });

    it('adds earnings for later orders, excludes both known wrapping fees and preserves fraud flags', function () {
        preferences.loyaltyPointsEarningRate = 2;
        order = createOrder('000001', 104.5, 'ORDER_GIFT_WRAP', 4);
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, false);
        assert.strictEqual(order.custom.loyaltyPointsEarned, 201);

        order = createOrder('000002', 15.5, 'order-gift-wrapping', 5);
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'flag' }).error, false);
        assert.strictEqual(order.custom.loyaltyPointsEarned, 21);
        assert.strictEqual(order.confirmationStatus, Order.CONFIRMATION_STATUS_NOTCONFIRMED);
        assert.strictEqual(shopper.profile.custom.loyaltyPointsBalance, 222);
        assert.strictEqual(JSON.parse(shopper.profile.custom.loyaltyPointsHistory).length, 2);
    });

    it('delegates to native placement for guests, signed-out shoppers, mismatched owners and disabled loyalty', function () {
        shopper.registered = false;
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, false);
        shopper.registered = true;
        shopper.authenticated = false;
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, false);
        shopper.authenticated = true;
        order.customerNo = 'C2';
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, false);
        order.customerNo = 'C1';
        preferences.enableLoyaltyProgram = false;
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, false);
        assert.strictEqual(nativeCalls, 4);
        assert.strictEqual(placementCalls, 0);
        assert.deepStrictEqual(shopper.profile.custom, {});
        assert.deepStrictEqual(order.custom, {});
    });

    it('leaves points untouched when native payment fails after copying redemption to the order', function () {
        var placeOrderRoute;
        var basket = setupRedemption();
        checkoutHelpers.captureRedemption(basket);
        var historyBefore = shopper.profile.custom.loyaltyPointsHistory;
        var controllerHelpers = Object.assign({}, checkoutHelpers, {
            calculatePaymentTransaction: function () { return { error: false }; },
            handlePayments: function () {
                assert.strictEqual(order.custom.loyaltyPointsRedeemed, 120);
                assert.strictEqual(order.custom.loyaltyDiscountAmount, 12);
                return { error: true };
            }
        });
        proxyquire(baseControllerPath, {
            server: {
                middleware: {},
                get: function () {},
                post: function (name, middleware, handler) {
                    if (name === 'PlaceOrder') {
                        placeOrderRoute = handler;
                    }
                },
                exports: function () {}
            },
            '*/cartridge/scripts/middleware/csrf': {},
            'dw/order/BasketMgr': { getCurrentBasket: function () { return basket; } },
            'dw/order/OrderMgr': orderMgr,
            'dw/web/Resource': { msg: function (key) { return key; } },
            'dw/system/Transaction': { wrap: function (callback) { callback(); } },
            'dw/web/URLUtils': {},
            '*/cartridge/scripts/helpers/basketCalculationHelpers': { calculateTotals: function () {} },
            '*/cartridge/scripts/helpers/hooks': function () { return {}; },
            '*/cartridge/scripts/checkout/checkoutHelpers': controllerHelpers,
            '*/cartridge/scripts/helpers/basketValidationHelpers': { validateProducts: function () { return {}; } },
            '*/cartridge/scripts/helpers/addressHelpers': {},
            '*/cartridge/scripts/hooks/validateOrder': {},
            '*/cartridge/scripts/hooks/postAuthorizationHandling': {}
        });

        var response;
        placeOrderRoute({
            currentCustomer: { raw: shopper },
            session: { privacyCache: { get: function () { return false; } } }
        }, {
            json: function (data) { response = data; }
        }, function () {});
        assert.strictEqual(response.error, true);
        assert.strictEqual(response.errorMessage, 'error.technical');
        assert.strictEqual(placementCalls, 0);
        assert.strictEqual(shopper.profile.custom.loyaltyPointsBalance, 150);
        assert.strictEqual(shopper.profile.custom.loyaltyPointsHistory, historyBefore);
        assert.strictEqual(order.custom.loyaltyPointsEarned, undefined);
    });

    it('validates and transfers redemption, spends FIFO and earns points on discounted merchandise', function () {
        var basket = setupRedemption();
        createRedemptionOrder(basket);
        assert.strictEqual(shopper.profile.custom.loyaltyPointsBalance, 150);
        assert.strictEqual(order.custom.loyaltyPointsRedeemed, 120);
        assert.strictEqual(order.custom.loyaltyDiscountAmount, 12);

        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, false);
        assert.strictEqual(shopper.profile.custom.loyaltyPointsBalance, 118);
        assert.deepStrictEqual(JSON.parse(shopper.profile.custom.loyaltyPointsHistory), [
            { orderId: 'ORD-001', earnedPoints: 100, usedPoints: 100 },
            { orderId: 'ORD-002', earnedPoints: 50, usedPoints: 20 },
            { orderId: 'ORD-003', earnedPoints: 88, usedPoints: 0 }
        ]);
        assert.deepStrictEqual(order.custom, {
            loyaltyPointsEarned: 88, loyaltyPointsRedeemed: 120, loyaltyDiscountAmount: 12
        });
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, true);
        assert.strictEqual(shopper.profile.custom.loyaltyPointsBalance, 118);
        assert.strictEqual(placementCalls, 1);
    });

    it('rejects selections cleared or changed during final recalculation', function () {
        var req = { currentCustomer: { raw: shopper } };
        var basket = setupRedemption();
        assert.strictEqual(checkoutHelpers.validatePayment(req, basket).error, true);
        checkoutHelpers.captureRedemption(basket);
        basket.adjustments = [];
        basket.custom.loyaltyPointsToRedeem = 0;
        assert.strictEqual(checkoutHelpers.validatePayment(req, basket).error, true);
        assert.strictEqual(request.custom.loyaltyRedemptionError, true);

        basket = setupRedemption();
        checkoutHelpers.captureRedemption(basket);
        basket.adjustments = [redemptionAdjustment(11)];
        basket.custom.loyaltyPointsToRedeem = 110;
        assert.strictEqual(checkoutHelpers.validatePayment(req, basket).error, true);
        assert.strictEqual(checkoutHelpers.createOrder(basket), null);
    });

    it('checks the balance and payment selection again before authorization', function () {
        var basket = setupRedemption();
        var req = { currentCustomer: { raw: shopper } };
        checkoutHelpers.captureRedemption(basket);
        shopper.profile.custom.loyaltyPointsBalance = 100;
        shopper.profile.custom.loyaltyPointsHistory = '[{"orderId":"ORD-001","earnedPoints":100,"usedPoints":0}]';
        assert.strictEqual(checkoutHelpers.validatePayment(req, basket).error, true);

        basket = setupRedemption();
        checkoutHelpers.captureRedemption(basket);
        assert.strictEqual(checkoutHelpers.validatePayment(req, basket).error, false);
        basket.adjustments = [redemptionAdjustment(11)];
        assert.strictEqual(checkoutHelpers.createOrder(basket), null);
    });

    it('fails a created order if its copied adjustment differs before authorization', function () {
        var basket = setupRedemption();
        checkoutHelpers.captureRedemption(basket);
        assert.strictEqual(checkoutHelpers.validatePayment({ currentCustomer: { raw: shopper } }, basket).error, false);
        order.adjustments = [];
        assert.strictEqual(checkoutHelpers.createOrder(basket), null);
        assert.strictEqual(failCalls, 1);
        assert.strictEqual(order.status.value, Order.ORDER_STATUS_FAILED);
        assert.strictEqual(shopper.profile.custom.loyaltyPointsBalance, 150);
    });

    it('rechecks the latest ledger and rejects a redemption the profile can no longer cover', function () {
        var basket = setupRedemption();
        createRedemptionOrder(basket);
        var latestHistory = '[{"orderId":"ORD-001","earnedPoints":100,"usedPoints":100},{"orderId":"ORD-002","earnedPoints":50,"usedPoints":0}]';
        shopper.profile.custom.loyaltyPointsHistory = latestHistory;
        shopper.profile.custom.loyaltyPointsBalance = 50;
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, true);
        assert.strictEqual(placementCalls, 0);
        assert.strictEqual(failCalls, 1);
        assert.strictEqual(shopper.profile.custom.loyaltyPointsHistory, latestHistory);
        assert.strictEqual(shopper.profile.custom.loyaltyPointsBalance, 50);
    });

    it('refuses to place a discounted order if loyalty was disabled after authorization', function () {
        var basket = setupRedemption();
        createRedemptionOrder(basket);
        preferences.enableLoyaltyProgram = false;
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, true);
        assert.strictEqual(placementCalls, 0);
        assert.strictEqual(nativeCalls, 0);
        assert.strictEqual(failCalls, 1);
        assert.strictEqual(shopper.profile.custom.loyaltyPointsBalance, 150);
    });

    it('keeps the ledger intact when native placement fails for a redeemed order', function () {
        var basket = setupRedemption();
        createRedemptionOrder(basket);
        var profileBefore = Object.assign({}, shopper.profile.custom);
        orderMgr.placeOrder = function () { return status(true); };
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, true);
        assert.strictEqual(order.status.value, Order.ORDER_STATUS_FAILED);
        assert.strictEqual(order.custom.loyaltyPointsEarned, undefined);
        assert.deepStrictEqual(shopper.profile.custom, profileBefore);
    });

    it('rolls back redemption and earning if the placement commit conflicts', function () {
        var basket = setupRedemption();
        createRedemptionOrder(basket);
        var winningProfile = {
            loyaltyPointsBalance: 30,
            loyaltyPointsHistory: '[{"orderId":"ORD-001","earnedPoints":100,"usedPoints":100},{"orderId":"ORD-002","earnedPoints":50,"usedPoints":20}]'
        };
        onCommit = function () {
            assert.strictEqual(shopper.profile.custom.loyaltyPointsBalance, 118);
            var conflict = new Error('Concurrent profile write rejected.');
            conflict.committedProfile = winningProfile;
            throw conflict;
        };
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, true);
        assert.strictEqual(failCalls, 1);
        assert.strictEqual(order.custom.loyaltyPointsEarned, undefined);
        assert.deepStrictEqual(shopper.profile.custom, winningProfile);
    });

    it('rolls back a failed native placement and fails the unplaced order separately', function () {
        orderMgr.placeOrder = function () { return status(true); };
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, true);
        assert.strictEqual(failCalls, 1);
        assert.strictEqual(order.status.value, Order.ORDER_STATUS_FAILED);
        assert.deepStrictEqual(shopper.profile.custom, {});
        assert.deepStrictEqual(order.custom, {});
    });

    it('refuses to place or award the same order again', function () {
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, false);
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, true);
        assert.strictEqual(failCalls, 0);
        order = createOrder('000001', 100);
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, true);
        assert.strictEqual(placementCalls, 1);
        assert.strictEqual(shopper.profile.custom.loyaltyPointsBalance, 100);
        assert.strictEqual(JSON.parse(shopper.profile.custom.loyaltyPointsHistory).length, 1);
    });

    it('rolls back placement and a partial profile write if the balance setter fails', function () {
        Object.defineProperty(shopper.profile.custom, 'loyaltyPointsBalance', {
            enumerable: true,
            get: function () { return 0; },
            set: function () { throw new Error('Profile write failed.'); }
        });
        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, true);
        assert.strictEqual(placementCalls, 1);
        assert.strictEqual(failCalls, 1);
        assert.strictEqual(order.status.value, Order.ORDER_STATUS_FAILED);
        assert.deepStrictEqual(shopper.profile.custom, { loyaltyPointsBalance: 0 });
        assert.deepStrictEqual(order.custom, {});
    });

    it('fails safely on a simulated earning conflict and leaves the committed ledger intact', function () {
        var committedProfile = {
            loyaltyPointsBalance: 50,
            loyaltyPointsHistory: '[{"orderId":"CONCURRENT","earnedPoints":50,"usedPoints":0}]'
        };
        onCommit = function () {
            assert.strictEqual(shopper.profile.custom.loyaltyPointsBalance, 100);
            var conflict = new Error('Concurrent profile update rejected at commit.');
            conflict.committedProfile = committedProfile;
            throw conflict;
        };

        assert.strictEqual(checkoutHelpers.placeOrder(order, { status: 'success' }).error, true);
        assert.strictEqual(failCalls, 1);
        assert.deepStrictEqual(shopper.profile.custom, committedProfile);
        assert.deepStrictEqual(order.custom, {});
        assert.strictEqual(order.confirmationStatus, undefined);
        assert.strictEqual(order.exportStatus, undefined);
    });
});
