'use strict';

var assert = require('assert');
var proxyquire = require('proxyquire').noCallThru();

/**
 * Model the native Money operations used by the helper.
 * @param {?number} value - amount, or null for unavailable money
 * @param {string} currencyCode - ISO currency code
 */
function Money(value, currencyCode) {
    this.available = value !== null;
    this.value = value;
    this.currencyCode = currencyCode;
    this.decimalValue = {
        multiply: function (factor) {
            return { get: function () { return value * factor; } };
        }
    };
}

Money.prototype.subtract = function (other) {
    assert.strictEqual(other.currencyCode, this.currencyCode);
    return new Money(this.available && other.available ? this.value - other.value : null, this.currencyCode);
};

Money.prototype.compareTo = function (other) {
    assert.strictEqual(other.currencyCode, this.currencyCode);
    return this.value - other.value;
};

describe('Loyalty helper', function () {
    var settings;
    var preferences;
    var loyalty;
    var customer;

    beforeEach(function () {
        settings = {
            enableLoyaltyProgram: true,
            loyaltyPointsEarningRate: 1,
            loyaltyPointsRedemptionRate: 10,
            minimumLoyaltyPointsRedemption: 10
        };
        loyalty = proxyquire('../../cartridges/app_custom_cartridge/cartridge/scripts/helpers/loyalty', {
            'dw/value/Money': Money,
            'dw/system/Site': {
                getCurrent: function () {
                    return {
                        getCustomPreferenceValue: function (name) { return settings[name]; }
                    };
                }
            }
        });
        preferences = loyalty.getPreferences();
        customer = {
            authenticated: true,
            registered: true,
            profile: {
                custom: {
                    loyaltyPointsHistory: '[{"orderId":"ORD-001","earnedPoints":100,"usedPoints":30}]',
                    loyaltyPointsBalance: 70
                }
            }
        };
    });

    it('reads the configured rates and rejects invalid preference values', function () {
        settings.loyaltyPointsEarningRate = 2;
        settings.loyaltyPointsRedemptionRate = 5;
        settings.minimumLoyaltyPointsRedemption = 15;
        assert.deepStrictEqual(loyalty.getPreferences(), {
            enabled: true, valid: true, earningRate: 2, redemptionRate: 5, minimumRedemption: 15
        });
        settings.loyaltyPointsRedemptionRate = 2.5;
        assert.strictEqual(loyalty.getPreferences().valid, false);
        settings.loyaltyPointsRedemptionRate = 5;
        settings.loyaltyPointsEarningRate = Infinity;
        assert.strictEqual(loyalty.getPreferences().valid, false);
        settings.loyaltyPointsEarningRate = 1;
        settings.minimumLoyaltyPointsRedemption = '15';
        assert.strictEqual(loyalty.getPreferences().valid, false);
        settings.minimumLoyaltyPointsRedemption = 15;
        settings.enableLoyaltyProgram = null;
        assert.strictEqual(loyalty.getPreferences().valid, false);
    });

    it('reads valid history and derives the balance and usage status', function () {
        var history = loyalty.readHistory(customer.profile);
        assert.strictEqual(history.ok, true);
        assert.strictEqual(loyalty.getAvailablePoints(history.entries), 70);
        assert.strictEqual(loyalty.getUsageStatus(history.entries[0]), 'partially-used');
        assert.strictEqual(loyalty.getUsageStatus({ earnedPoints: 5, usedPoints: 0 }), 'unused');
        assert.strictEqual(loyalty.getUsageStatus({ earnedPoints: 5, usedPoints: 5 }), 'fully-used');
        assert.strictEqual(loyalty.getUsageStatus({ earnedPoints: 0, usedPoints: 0 }), null);
    });

    it('rejects invalid history, duplicate IDs and a mismatched balance without writing', function () {
        [
            '{',
            '{}',
            '[{"orderId":"A","earnedPoints":5,"usedPoints":6}]',
            '[{"orderId":"A","earnedPoints":5,"usedPoints":0},{"orderId":"A","earnedPoints":5,"usedPoints":0}]'
        ].forEach(function (raw) {
            customer.profile.custom.loyaltyPointsHistory = raw;
            assert.strictEqual(loyalty.updateProfileLoyalty(customer, 'NEW', 0, 2, preferences).reason, 'invalid-history');
            assert.strictEqual(customer.profile.custom.loyaltyPointsHistory, raw);
            assert.strictEqual(customer.profile.custom.loyaltyPointsBalance, 70);
        });
        customer.profile.custom.loyaltyPointsHistory = '';
        assert.strictEqual(loyalty.updateProfileLoyalty(customer, 'NEW', 0, 2, preferences).reason, 'inconsistent-balance');
        assert.strictEqual(customer.profile.custom.loyaltyPointsHistory, '');
        assert.strictEqual(customer.profile.custom.loyaltyPointsBalance, 70);
    });

    it('earns on adjusted net merchandise less wrapping and floors the result', function () {
        var order = {
            getAdjustedMerchandizeTotalNetPrice: function () { return new Money(25.4, 'USD'); },
            getPriceAdjustmentByPromotionID: function (id) {
                return { netPrice: new Money(id === 'ORDER_GIFT_WRAP' ? 3 : 4, 'USD') };
            }
        };
        assert.strictEqual(loyalty.calculateEarnedPoints(order, preferences), 18);
        settings.loyaltyPointsEarningRate = 2;
        assert.strictEqual(loyalty.calculateEarnedPoints(order, loyalty.getPreferences()), 36);
        order.getPriceAdjustmentByPromotionID = function () { return { netPrice: new Money(null, 'USD') }; };
        assert.strictEqual(loyalty.calculateEarnedPoints(order, preferences), null);
        order.getAdjustedMerchandizeTotalNetPrice = function () { return new Money(null, 'USD'); };
        assert.strictEqual(loyalty.calculateEarnedPoints(order, preferences), null);
    });

    it('converts valid increments to native Money in the requested currency', function () {
        var discount = loyalty.calculateDiscount(30, 'USD', preferences);
        assert(discount instanceof Money);
        assert.strictEqual(discount.currencyCode, 'USD');
        assert.strictEqual(discount.value, 3);
        settings.loyaltyPointsRedemptionRate = 5;
        assert.strictEqual(loyalty.calculateDiscount(30, 'EUR', loyalty.getPreferences()).value, 6);
        assert.strictEqual(loyalty.calculateDiscount(15, 'USD', preferences), null);
    });

    it('accepts a valid redemption at the discount cap and allows explicit removal', function () {
        var redemption = loyalty.validateRedemption(20, customer, new Money(2, 'USD'), preferences);
        assert.strictEqual(redemption.ok, true);
        assert.strictEqual(redemption.discount.value, 2);
        assert.deepStrictEqual(loyalty.validateRedemption(0, customer, null, preferences), {
            ok: true, points: 0, discount: null
        });
    });

    it('rejects invalid points, insufficient balance and discounts above the cap', function () {
        var cap = new Money(4, 'USD');
        assert.strictEqual(loyalty.validateRedemption(-10, customer, cap, preferences).reason, 'invalid-points');
        assert.strictEqual(loyalty.validateRedemption(10.5, customer, cap, preferences).reason, 'invalid-points');
        assert.strictEqual(loyalty.validateRedemption(5, customer, cap, preferences).reason, 'invalid-redemption-increment');
        assert.strictEqual(loyalty.validateRedemption(15, customer, cap, preferences).reason, 'invalid-redemption-increment');
        assert.strictEqual(loyalty.validateRedemption(80, customer, cap, preferences).reason, 'insufficient-points');
        assert.strictEqual(loyalty.validateRedemption(50, customer, cap, preferences).reason, 'discount-exceeds-eligible-amount');
        assert.strictEqual(loyalty.validateRedemption(10, customer, new Money(null, 'USD'), preferences).reason, 'invalid-eligible-amount');
        settings.minimumLoyaltyPointsRedemption = 20;
        assert.strictEqual(loyalty.validateRedemption(10, customer, cap, loyalty.getPreferences()).reason, 'invalid-redemption-increment');
    });

    it('rejects guests, signed-out customers and a disabled program', function () {
        var cap = new Money(10, 'USD');
        assert.strictEqual(loyalty.validateRedemption(10, { authenticated: true, registered: false }, cap, preferences).reason, 'ineligible-customer');
        customer.authenticated = false;
        assert.strictEqual(loyalty.validateRedemption(10, customer, cap, preferences).reason, 'ineligible-customer');
        assert.strictEqual(loyalty.updateProfileLoyalty(customer, 'NEW', 0, 5, preferences).reason, 'ineligible-customer');
        customer.authenticated = true;
        settings.enableLoyaltyProgram = false;
        assert.strictEqual(loyalty.validateRedemption(10, customer, cap, loyalty.getPreferences()).reason, 'program-disabled');
        assert.strictEqual(loyalty.updateProfileLoyalty(customer, 'NEW', 0, 5, loyalty.getPreferences()).reason, 'program-disabled');
        assert.strictEqual(customer.profile.custom.loyaltyPointsBalance, 70);
    });

    it('consumes oldest earnings first across full and partial entries without changing originals', function () {
        var entries = [
            { orderId: 'A', earnedPoints: 10, usedPoints: 10 },
            { orderId: 'B', earnedPoints: 12, usedPoints: 4 },
            { orderId: 'C', earnedPoints: 15, usedPoints: 0 },
            { orderId: 'D', earnedPoints: 8, usedPoints: 0 }
        ];
        var updated = loyalty.deductFIFO(entries, 20);
        assert.deepStrictEqual(updated.map(function (entry) { return entry.usedPoints; }), [10, 12, 12, 0]);
        assert.deepStrictEqual(updated.map(function (entry) { return entry.earnedPoints; }), [10, 12, 15, 8]);
        assert.deepStrictEqual(entries.map(function (entry) { return entry.usedPoints; }), [10, 4, 0, 0]);
        assert.strictEqual(loyalty.getAvailablePoints(updated), 11);
        assert.strictEqual(loyalty.getAvailablePoints(loyalty.deductFIFO(entries, 31)), 0);
        assert.strictEqual(loyalty.deductFIFO(entries, 32), null);
    });

    it('records a first order and deduplicates later processing', function () {
        customer.profile.custom = {};
        assert.deepStrictEqual(loyalty.updateProfileLoyalty(customer, 'FIRST', 0, 25, preferences), {
            ok: true, balance: 25
        });
        assert.strictEqual(loyalty.hasProcessedOrder(loyalty.readHistory(customer.profile).entries, 'FIRST'), true);
        assert.strictEqual(loyalty.updateProfileLoyalty(customer, 'FIRST', 0, 25, preferences).reason, 'already-processed');
        assert.deepStrictEqual(JSON.parse(customer.profile.custom.loyaltyPointsHistory), [
            { orderId: 'FIRST', earnedPoints: 25, usedPoints: 0 }
        ]);
        assert.strictEqual(customer.profile.custom.loyaltyPointsBalance, 25);
    });

    it('deducts existing earnings before awarding new points and records zero-earned orders', function () {
        assert.strictEqual(loyalty.updateProfileLoyalty(customer, 'NEW', 80, 20, preferences).reason, 'insufficient-points');
        assert.strictEqual(customer.profile.custom.loyaltyPointsBalance, 70);
        assert.deepStrictEqual(loyalty.updateProfileLoyalty(customer, 'NEW', 60, 5, preferences), {
            ok: true, balance: 15
        });
        assert.deepStrictEqual(loyalty.updateProfileLoyalty(customer, 'REDEEM', 10, 0, preferences), {
            ok: true, balance: 5
        });
        assert.deepStrictEqual(JSON.parse(customer.profile.custom.loyaltyPointsHistory), [
            { orderId: 'ORD-001', earnedPoints: 100, usedPoints: 100 },
            { orderId: 'NEW', earnedPoints: 5, usedPoints: 0 },
            { orderId: 'REDEEM', earnedPoints: 0, usedPoints: 0 }
        ]);
        assert.strictEqual(loyalty.updateProfileLoyalty(customer, 'REDEEM', 10, 0, preferences).reason, 'already-processed');
        assert.strictEqual(customer.profile.custom.loyaltyPointsBalance, 5);
    });

    it('rejects a profile balance beyond the SFCC Integer range without writing', function () {
        var raw = '[{"orderId":"A","earnedPoints":2147483647,"usedPoints":0}]';
        customer.profile.custom.loyaltyPointsHistory = raw;
        customer.profile.custom.loyaltyPointsBalance = 2147483647;
        assert.strictEqual(loyalty.updateProfileLoyalty(customer, 'NEW', 0, 1, preferences).reason, 'balance-out-of-range');
        assert.strictEqual(customer.profile.custom.loyaltyPointsHistory, raw);
        assert.strictEqual(customer.profile.custom.loyaltyPointsBalance, 2147483647);
    });
});
