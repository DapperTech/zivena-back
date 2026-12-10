import { InferSchemaType, Schema, model, models } from "mongoose";

const addressSchema = new Schema(
  {
    street: { type: String, default: null },
    externalNumber: { type: String, default: null },
    internalNumber: { type: String, default: null },
    neighborhood: { type: String, default: null },
    city: { type: String, default: null },
    state: { type: String, default: null },
    country: { type: String, default: null },
    postalCode: { type: String, default: null },
    references: { type: String, default: null }
  },
  { _id: false }
);

const quotationContactSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    company: { type: String, default: null, trim: true },
    email: { type: String, default: null, trim: true, lowercase: true },
    phone: { type: String, default: null, trim: true }
  },
  { _id: false }
);

const quotationAssigneeSchema = new Schema(
  {
    userId: { type: String, default: null },
    uid: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, default: null, trim: true, lowercase: true }
  },
  { _id: false }
);

// Internal cost data for supplier price integrations. Never exposed publicly.
const quotationItemPricingSchema = new Schema(
  {
    unitCost: { type: Number, default: null, min: 0 },
    source: { type: String, default: null, trim: true },
    reference: { type: String, default: null, trim: true },
    updatedAt: { type: Date, default: null },
    productUnitCost: { type: Number, default: undefined, min: 0 },
    printingUnitCost: { type: Number, default: undefined, min: 0 },
    minimumCharge: { type: Number, default: undefined, min: 0 },
    quantity: { type: Number, default: undefined, min: 1 },
    technique: { type: String, default: undefined, trim: true },
    status: { type: String, default: undefined, enum: ["priced", "partial", "manual", null] },
    message: { type: String, default: undefined, trim: true }
  },
  { _id: false }
);

const quotationGroupSchema = new Schema(
  {
    id: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, default: null, trim: true },
    selection: { type: String, enum: ["single", "multiple"], default: "multiple" }
  },
  { _id: false }
);

const quotationPublicationSchema = new Schema(
  {
    token: { type: String, required: true },
    enabled: { type: Boolean, default: true },
    createdAt: { type: Date, required: true },
    notifiedRevision: { type: Number, default: null },
    notifiedAt: { type: Date, default: null },
    firstViewedAt: { type: Date, default: null },
    lastViewedAt: { type: Date, default: null },
    viewCount: { type: Number, default: 0 },
    lastSelectionAt: { type: Date, default: null },
    selectionSeenAt: { type: Date, default: null }
  },
  { _id: false }
);

const quotationItemSchema = new Schema(
  {
    lineId: { type: String, default: null, trim: true },
    groupId: { type: String, default: null, trim: true },
    productId: { type: String, default: null, trim: true },
    sku: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    imageUrl: { type: String, default: null, trim: true },
    technique: { type: String, default: null, trim: true },
    requiresArtwork: Boolean,
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    totalPrice: { type: Number, required: true, min: 0 },
    pricing: { type: quotationItemPricingSchema, default: undefined },
    metadata: { type: Schema.Types.Mixed, default: {} }
  },
  { _id: false }
);

const quotationSchema = new Schema(
  {
    folio: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      index: true
    },
    clientId: {
      type: Schema.Types.ObjectId,
      ref: "Client",
      default: null,
      index: true
    },
    leadId: {
      type: Schema.Types.ObjectId,
      ref: "Lead",
      default: null,
      unique: true,
      sparse: true,
      index: true
    },
    source: {
      type: String,
      enum: ["manual", "website"],
      required: true,
      default: "manual",
      index: true
    },
    contact: {
      type: quotationContactSchema,
      required: true
    },
    products: {
      type: [quotationItemSchema],
      required: true,
      default: []
    },
    groups: {
      type: [quotationGroupSchema],
      default: []
    },
    showPrices: { type: Boolean, default: true },
    publication: {
      type: quotationPublicationSchema,
      default: null
    },
    selections: { type: [Schema.Types.Mixed], default: [], select: false },
    address: {
      type: addressSchema,
      default: null
    },
    status: {
      type: String,
      enum: ["draft", "generated", "sent", "approved", "rejected", "expired"],
      default: "draft",
      index: true
    },
    subtotal: {
      type: Number,
      required: true,
      min: 0,
      default: 0
    },
    taxRate: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
      default: 16
    },
    tax: {
      type: Number,
      required: true,
      min: 0,
      default: 0
    },
    total: {
      type: Number,
      required: true,
      min: 0,
      default: 0
    },
    currency: {
      type: String,
      required: true,
      default: "MXN",
      uppercase: true
    },
    expiresAt: {
      type: Date,
      default: null
    },
    notes: {
      type: String,
      default: null
    },
    terms: {
      type: String,
      default: null
    },
    assignedTo: {
      type: quotationAssigneeSchema,
      default: null
    },
    generatedAt: {
      type: Date,
      default: null
    },
    version: { type: Number, default: 0 },
    revision: { type: Number, default: 1 },
    revisions: { type: [Schema.Types.Mixed], default: [], select: false },
    events: { type: [Schema.Types.Mixed], default: [], select: false },
    metadata: {
      type: Schema.Types.Mixed,
      default: {}
    }
  },
  {
    collection: "quotations",
    timestamps: true,
    versionKey: false
  }
);

quotationSchema.index({ status: 1, updatedAt: -1 });
quotationSchema.index({ "assignedTo.uid": 1, updatedAt: -1 });
quotationSchema.index({ "publication.lastSelectionAt": 1 }, { partialFilterExpression: { "publication.lastSelectionAt": { $type: "date" } } });
quotationSchema.index({ "publication.token": 1 }, { unique: true, partialFilterExpression: { "publication.token": { $type: "string" } } });

export type QuotationDocument = InferSchemaType<typeof quotationSchema> & {
  _id: { toString(): string };
};

export const QuotationModel = models.Quotation || model("Quotation", quotationSchema);
