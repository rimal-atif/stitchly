// Review moderation setting.
// false (default): new reviews appear immediately; the admin can hide them later.
// true: new and edited reviews wait for admin approval before they are shown.
export const REVIEWS_REQUIRE_APPROVAL = process.env.REVIEWS_REQUIRE_APPROVAL === 'true';

export const REVIEW_COMMENT_MIN = 10;
export const REVIEW_COMMENT_MAX = 1000;
