'use strict';

var Transaction = require('dw/system/Transaction');

function saveProfile(profile, externalProfile) {
    if (!profile || !externalProfile) {
        return;
    }

    Transaction.wrap(function () {
        if (typeof externalProfile.picture === 'string'
            && /^https:\/\//i.test(externalProfile.picture)) {
            profile.custom.googleProfileImageUrl =
                externalProfile.picture;
        }
    });
}

module.exports = {
    saveProfile: saveProfile
};
