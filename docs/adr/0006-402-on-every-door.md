# An unpaid call gets the answer 402

**What.** The gate that checks who may run an action also asks for the money. A call to a priced action that is not paid gets status 402, with the address where a person can pay. This holds for a page, for the API, and for each door that comes later.

**Why.** If each page asks for money in its own way, one of them forgets. With one gate, nobody can sell a thing and skip the payment. Software can read the answer too, so an agent knows what to do next.

**What we gave up.** A page has to read an error to find the address of the checkout, where a redirect would be shorter.
