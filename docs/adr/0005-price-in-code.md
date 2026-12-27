# A price is written in the code

**What.** An action that sells has a `price` with the amount, the currency and the title. The app sends these to Stripe. No price ID from Stripe is stored, and no caller can send a price.

**Why.** There is one source. The page, the checkout and the docs cannot differ. A review sees each change of a price, and a test can buy the thing.

**What we gave up.** A new price is a deploy. A person who only knows the Stripe dashboard cannot change one. If you test prices every week, or sell many things, this gets in the way.
