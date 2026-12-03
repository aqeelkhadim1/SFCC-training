'use strict';

var assert = require('assert');
var fs = require('fs');
var vm = require('vm');
var proxyquire = require('proxyquire').noCallThru();

var root = '../../cartridges/app_custom_cartridge/cartridge/';
var sfra = '../../../storefront-reference-architecture-master/cartridges/';
var Route = require(sfra + 'modules/server/route');
var middleware = require(sfra + 'modules/server/middleware');

function Money(value, currencyCode) {
    this.available = true;
    this.value = value;
    this.currencyCode = currencyCode;
}

Money.prototype.subtract = function (other) {
    return new Money(this.value - other.value, this.currencyCode);
};

Money.prototype.compareTo = function (other) {
    return this.value - other.value;
};

function priceAdjustment(id, value, isCustom) {
    var adjustment = {
        promotionID: id,
        isCustom: function () { return isCustom; },
        setLineItemText: function () {},
        setPriceValue: function (amount) {
            this.basePrice = new Money(amount, 'USD');
            this.netPrice = this.basePrice;
        }
    };
    adjustment.setPriceValue(value);
    return adjustment;
}

describe('Checkout redemption preview', function () {
    var shopper;
    var basket;
    var preferences;
    var loyalty;
    var calculator;
    var taxPolicy;
    var instanceType;
    var calls;
    var csrfValid;
    var useTaxExtension;
    var Totals;

    function Basket() {}

    function adjustmentsFor(id) {
        return basket.adjustments.filter(function (adjustment) {
            return adjustment.promotionID === id;
        });
    }

    function payableAmount() {
        return basket.getAdjustedMerchandizeTotalNetPrice().value + basket.shipping + basket.tax;
    }

    function loadController() {
        var chain;
        var csrf = proxyquire(sfra + 'app_storefront_base/cartridge/scripts/middleware/csrf', {
            'dw/web/CSRFProtection': { validateRequest: function () { return csrfValid; } },
            'dw/customer/CustomerMgr': { logoutCustomer: function () {} },
            'dw/web/URLUtils': { url: function (name) { return name; } }
        });
        proxyquire(root + 'controllers/CheckoutServices', {
            server: {
                extend: function () {},
                prepend: function () {},
                append: function () {},
                middleware: middleware,
                post: function (name) {
                    assert.strictEqual(name, 'UpdateLoyaltyRedemption');
                    chain = [middleware.post].concat(Array.prototype.slice.call(arguments, 1));
                },
                exports: function () {}
            },
            'dw/order/BasketMgr': { getCurrentBasket: function () { return basket; } },
            'dw/web/Resource': { msg: function (key) { return key; } },
            '*/cartridge/scripts/middleware/csrf': csrf,
            '*/cartridge/scripts/checkout/checkoutHelpers': {},
            '*/cartridge/scripts/helpers/loyalty': loyalty,
            '*/cartridge/models/totals': Totals
        });
        return chain;
    }

    function postRedemption(action, points) {
        var response = {};
        var route = new Route('UpdateLoyaltyRedemption', loadController(), {
            httpMethod: 'POST',
            https: true,
            path: '/UpdateLoyaltyRedemption',
            querystring: '',
            locale: { id: 'en_US' },
            currentCustomer: { raw: shopper },
            form: { action: action, points: points }
        }, {
            setViewData: function () {},
            setStatusCode: function (value) { response.statusCode = value; },
            json: function (data) { response.json = data; },
            redirect: function (url) { this.redirectUrl = url; },
            base: { redirect: function (url) { response.redirect = url; } }
        });
        route.getRoute()();
        return response;
    }

    beforeEach(function () {
        shopper = {
            authenticated: true,
            registered: true,
            profile: {
                customerNo: 'C1',
                custom: {
                    loyaltyPointsBalance: 150,
                    loyaltyPointsHistory: '[{"orderId":"A","earnedPoints":150,"usedPoints":0}]'
                }
            }
        };
        basket = Object.assign(new Basket(), {
            customerNo: 'C1',
            currencyCode: 'USD',
            custom: {},
            merchandise: 100,
            shipping: 0,
            tax: 0,
            adjustments: [],
            getAdjustedMerchandizeTotalNetPrice: function () {
                return new Money(this.adjustments.reduce(function (sum, adjustment) {
                    return sum + adjustment.netPrice.value;
                }, this.merchandise), 'USD');
            },
            getPriceAdjustmentByPromotionID: function (id) { return adjustmentsFor(id)[0]; },
            getPriceAdjustments: function () {
                var items = this.adjustments.slice();
                var offset = 0;
                return {
                    iterator: function () {
                        return {
                            hasNext: function () { return offset < items.length; },
                            next: function () { return items[offset++]; }
                        };
                    }
                };
            },
            createPriceAdjustment: function (id) {
                var adjustment = priceAdjustment(id, 0, true);
                this.adjustments.push(adjustment);
                return adjustment;
            },
            removePriceAdjustment: function (adjustment) {
                this.adjustments.splice(this.adjustments.indexOf(adjustment), 1);
            }
        });
        preferences = {
            enableLoyaltyProgram: true,
            loyaltyPointsEarningRate: 1,
            loyaltyPointsRedemptionRate: 10,
            minimumLoyaltyPointsRedemption: 10
        };
        taxPolicy = 1;
        instanceType = 0;
        calls = [];
        csrfValid = true;
        useTaxExtension = true;
        loyalty = proxyquire(root + 'scripts/helpers/loyalty', {
            'dw/value/Money': Money,
            'dw/system/Site': {
                getCurrent: function () {
                    return { getCustomPreferenceValue: function (name) { return preferences[name]; } };
                }
            },
            'dw/system/System': {
                DEVELOPMENT_SYSTEM: 0,
                getInstanceType: function () { return instanceType; }
            },
            'dw/web/Resource': { msg: function (key) { return key; } },
            'dw/system/Transaction': {
                wrap: function (callback) {
                    var custom = Object.assign({}, basket.custom);
                    var adjustments = basket.adjustments.slice();
                    try {
                        return callback();
                    } catch (e) {
                        basket.custom = custom;
                        basket.adjustments = adjustments;
                        throw e;
                    }
                }
            },
            '*/cartridge/scripts/helpers/basketCalculationHelpers': {
                calculateTotals: function (target) { calculator.calculateTotals(target); }
            }
        });

        var calculatorPath = require.resolve(root + 'scripts/helpers/basketCalculationHelpers');
        var runtimeModule = {
            exports: {},
            superModule: {
                calculateTotals: function (target) {
                    calls.push('promotions');
                    assert.strictEqual(adjustmentsFor('LOYALTY_DISCOUNT').length, 0);
                    if (useTaxExtension) {
                        calculator.calculateTaxes(target);
                    }
                },
                calculateTaxes: function () {
                    var discount = adjustmentsFor('LOYALTY_DISCOUNT')[0];
                    calls.push(discount ? discount.basePrice.value : 'tax-without-loyalty');
                    return { taxes: [] };
                }
            }
        };
        var dependencies = {
            'dw/order/TaxMgr': { TAX_POLICY_GROSS: 0, getTaxationPolicy: function () { return taxPolicy; } },
            '*/cartridge/scripts/helpers/loyalty': loyalty,
            '*/cartridge/scripts/helpers/orderGiftWrapping': {
                prepareCalculation: function () {
                    calls.push('prepare-wrapping');
                    adjustmentsFor('ORDER_GIFT_WRAP').forEach(function (fee) { basket.removePriceAdjustment(fee); });
                },
                applyAdjustment: function () {
                    calls.push('apply-wrapping');
                    if (basket.wrappingFee) {
                        basket.adjustments.push(priceAdjustment('ORDER_GIFT_WRAP', basket.wrappingFee, true));
                    }
                }
            }
        };
        vm.runInNewContext(fs.readFileSync(calculatorPath, 'utf8'), {
            module: runtimeModule,
            customer: shopper,
            require: function (name) { return dependencies[name]; }
        }, { filename: calculatorPath });
        calculator = runtimeModule.exports;

        var totalsPath = require.resolve(root + 'models/totals');
        var totalsModule = {
            exports: {},
            superModule: function () {
                this.grandTotal = payableAmount();
                this.orderLevelDiscountTotal = {
                    value: basket.merchandise - payableAmount()
                };
            }
        };
        var totalsDependencies = {
            'dw/order/Basket': Basket,
            'dw/value/Money': Money,
            'dw/web/Resource': {
                msgf: function (key, bundle, fallback, value, currencyAmount) {
                    return [key, value, currencyAmount].join(' ').trim();
                }
            },
            'dw/util/StringUtils': { formatMoney: function (amount) { return amount.value + ' ' + amount.currencyCode; } },
            '*/cartridge/scripts/helpers/loyalty': loyalty,
            '*/cartridge/scripts/helpers/orderGiftWrapping': { getAdjustment: function () { return null; } },
            '*/cartridge/scripts/renderTemplateHelper': {}
        };
        vm.runInNewContext(fs.readFileSync(totalsPath, 'utf8'), {
            module: totalsModule,
            customer: shopper,
            require: function (name) { return totalsDependencies[name]; }
        }, { filename: totalsPath });
        Totals = totalsModule.exports;
    });

    it('applies, reapplies and removes through the checkout endpoint without spending points', function () {
        var profileBefore = Object.assign({}, shopper.profile.custom);
        var response = postRedemption('apply', '50');
        assert.strictEqual(response.json.error, false);
        assert.strictEqual(response.json.totals.grandTotal, 95);
        assert.strictEqual(response.json.totals.orderLevelDiscountTotal.value, 5);
        assert.strictEqual(response.json.totals.loyalty.discountFormatted, '-5 USD');
        assert.strictEqual(response.json.totals.loyalty.availablePoints, 150);
        assert.deepStrictEqual(response.json.loyalty, {
            selectedPoints: 50, discountAmount: 5, availablePoints: 150
        });
        assert.strictEqual(basket.custom.loyaltyPointsToRedeem, 50);
        assert.strictEqual(adjustmentsFor('LOYALTY_DISCOUNT')[0].basePrice.value, -5);
        assert.deepStrictEqual(calls, ['prepare-wrapping', 'promotions', -5, 'apply-wrapping']);

        assert.strictEqual(postRedemption('apply', '60').json.totals.grandTotal, 94);
        calculator.calculateTotals(basket);
        assert.strictEqual(adjustmentsFor('LOYALTY_DISCOUNT').length, 1);
        assert.strictEqual(payableAmount(), 94);

        assert.strictEqual(postRedemption('remove').json.totals.grandTotal, 100);
        assert.strictEqual(basket.custom.loyaltyPointsToRedeem, 0);
        assert.strictEqual(adjustmentsFor('LOYALTY_DISCOUNT').length, 0);
        assert.deepStrictEqual(shopper.profile.custom, profileBefore);
    });

    it('exposes checkout display data for eligible customers even with a zero balance', function () {
        shopper.profile.custom = {};
        var result = new Totals(basket).loyalty;
        assert.strictEqual(result.availablePoints, 0);
        assert.strictEqual(result.selectedPoints, 0);
        assert.strictEqual(result.rateLabel, 'label.loyalty.rate 10 1 USD');
        assert.strictEqual(result.minimumLabel, 'label.loyalty.minimum 10');

        shopper.registered = false;
        assert.strictEqual(new Totals(basket).loyalty, null);
        shopper.registered = true;
        preferences.enableLoyaltyProgram = false;
        assert.strictEqual(new Totals(basket).loyalty, null);
        preferences.enableLoyaltyProgram = true;
        instanceType = 2;
        assert.strictEqual(new Totals(basket).loyalty, null);
    });

    it('rejects invalid points, increments, insufficient balance and amounts above merchandise', function () {
        basket.merchandise = 10;
        [
            ['-10', 'invalid-redemption-request'],
            ['10.5', 'invalid-redemption-request'],
            ['5', 'invalid-redemption-increment'],
            ['15', 'invalid-redemption-increment'],
            ['160', 'insufficient-points'],
            ['110', 'discount-exceeds-eligible-amount']
        ].forEach(function (test) {
            var response = postRedemption('apply', test[0]);
            assert.strictEqual(response.statusCode, 400);
            assert.strictEqual(response.json.reason, test[1]);
        });
        assert.deepStrictEqual(basket.custom, {});
        assert.deepStrictEqual(calls, []);
    });

    it('lets native AJAX CSRF stop invalid requests before changing the basket', function () {
        csrfValid = false;
        var response = postRedemption('apply', '50');
        assert.strictEqual(response.redirect, 'CSRF-AjaxFail');
        assert.strictEqual(response.json, undefined);
        assert.deepStrictEqual(basket.custom, {});
        assert.deepStrictEqual(calls, []);
    });

    it('rejects guests, other basket owners, disabled loyalty and non-development instances', function () {
        shopper.registered = false;
        assert.strictEqual(postRedemption('apply', '50').json.reason, 'ineligible-customer');
        shopper.registered = true;
        basket.customerNo = 'C2';
        assert.strictEqual(postRedemption('apply', '50').json.reason, 'ineligible-customer');
        basket.customerNo = 'C1';
        preferences.enableLoyaltyProgram = false;
        assert.strictEqual(postRedemption('apply', '50').json.reason, 'program-disabled');
        preferences.enableLoyaltyProgram = true;
        instanceType = 2;
        assert.strictEqual(postRedemption('apply', '50').json.reason, 'redemption-preview-unavailable');
        assert.deepStrictEqual(basket.custom, {});
    });

    it('clears stale selections when balance, eligibility, settings or merchandise change', function () {
        [
            function () { shopper.authenticated = false; },
            function () { preferences.enableLoyaltyProgram = false; },
            function () { basket.merchandise = 4; },
            function () { preferences.loyaltyPointsRedemptionRate = 20; },
            function () {
                shopper.profile.custom.loyaltyPointsBalance = 40;
                shopper.profile.custom.loyaltyPointsHistory = '[{"orderId":"A","earnedPoints":150,"usedPoints":110}]';
            }
        ].forEach(function (change, index) {
            shopper.authenticated = true;
            preferences.enableLoyaltyProgram = true;
            preferences.loyaltyPointsRedemptionRate = 10;
            basket.merchandise = 100;
            assert.strictEqual(postRedemption('apply', '50').json.error, false, String(index));
            change();
            calculator.calculateTotals(basket);
            assert.strictEqual(basket.custom.loyaltyPointsToRedeem, 0);
            assert.strictEqual(adjustmentsFor('LOYALTY_DISCOUNT').length, 0);
        });
    });

    it('excludes tax, shipping and both wrapping IDs while keeping standard promotions', function () {
        basket.merchandise = 12;
        basket.shipping = 20;
        basket.tax = 10;
        basket.wrappingFee = 6;
        basket.adjustments.push(priceAdjustment('PROMOTION', -3, false));
        basket.adjustments.push(priceAdjustment('ORDER_GIFT_WRAP', 6, true));
        basket.adjustments.push(priceAdjustment('order-gift-wrapping', 2, true));
        assert.strictEqual(loyalty.getEligibleMerchandiseAmount(basket).value, 9);
        assert.strictEqual(postRedemption('apply', '100').json.reason, 'discount-exceeds-eligible-amount');
        assert.strictEqual(postRedemption('apply', '90').json.totals.grandTotal, 38);
        assert.strictEqual(adjustmentsFor('PROMOTION').length, 1);
        assert.strictEqual(adjustmentsFor('ORDER_GIFT_WRAP').length, 1);
        assert.strictEqual(adjustmentsFor('order-gift-wrapping').length, 1);
    });

    it('updates an existing adjustment and removes duplicate custom adjustments at tax time', function () {
        var first = priceAdjustment('LOYALTY_DISCOUNT', -3, true);
        basket.adjustments.push(first, priceAdjustment('LOYALTY_DISCOUNT', -2, true));
        basket.custom.loyaltyPointsToRedeem = 60;
        calculator.calculateTaxes(basket);
        assert.deepStrictEqual(adjustmentsFor('LOYALTY_DISCOUNT'), [first]);
        assert.strictEqual(first.basePrice.value, -6);
    });

    it('refreshes gross-basket tax before the final tax pass with loyalty', function () {
        taxPolicy = 0;
        assert.strictEqual(postRedemption('apply', '50').json.totals.grandTotal, 95);
        assert.deepStrictEqual(calls, ['prepare-wrapping', 'promotions', 'tax-without-loyalty', 'promotions', -5, 'apply-wrapping']);
    });

    it('rolls back a selection when the active calculator skips the tax extension', function () {
        useTaxExtension = false;
        var response = postRedemption('apply', '50');
        assert.strictEqual(response.json.reason, 'redemption-calculation-changed');
        assert.deepStrictEqual(basket.custom, {});
        assert.strictEqual(adjustmentsFor('LOYALTY_DISCOUNT').length, 0);
        assert.strictEqual(shopper.profile.custom.loyaltyPointsBalance, 150);
    });
});
