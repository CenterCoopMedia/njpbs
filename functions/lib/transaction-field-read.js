"use strict";

const { Transaction } = require("firebase-admin/firestore");

// A wrapper that observes each read takes references only and reads whole documents.
const readFieldsInTransaction = (transaction, refs, fields) =>
  transaction instanceof Transaction
    ? transaction.getAll(...refs, { fieldMask: [...fields] })
    : transaction.getAll(...refs);

module.exports = { readFieldsInTransaction };
