import { InferSchemaType, Schema, model, models } from "mongoose";

import { followUpSchema } from "../followUps/followUp.schema";

const leadProductSchema = new Schema(
  {
    productId: { type: String, default: null },
    publicName: { type: String, trim: true },
    publicSku: { type: String, trim: true },
    sku: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    variantLabel: { type: String, trim: true },
    quantity: { type: Number, required: true, min: 1 },
    technique: { type: String, default: null, trim: true },
    requiresArtwork: Boolean,
    websiteArtworkPending: Boolean,
    variantId: { type: String, trim: true },
    variant: { type: String, trim: true },
    imageUrl: { type: String, default: null, trim: true }
  },
  { _id: false }
);

const leadAssigneeSchema = new Schema(
  {
    userId: { type: String, default: null },
    uid: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, default: null, trim: true, lowercase: true }
  },
  { _id: false }
);

const leadSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    contactName: { type: String, required: true, trim: true },
    company: { type: String, default: null, trim: true },
    email: { type: String, default: null, trim: true, lowercase: true },
    phone: { type: String, default: null, trim: true },
    source: {
      type: String,
      enum: ["websiteQuote", "websiteContact", "manual", "referral"],
      required: true,
      default: "manual",
      index: true
    },
    stage: {
      type: String,
      enum: ["new", "contacted", "proposal", "won", "lost"],
      required: true,
      default: "new",
      index: true
    },
    boardPosition: { type: String },
    priority: {
      type: String,
      enum: ["low", "medium", "high"],
      required: true,
      default: "medium"
    },
    estimatedValue: { type: Number, required: true, default: 0, min: 0 },
    currency: { type: String, required: true, default: "MXN", uppercase: true },
    deadline: { type: Date, default: null },
    message: { type: String, default: null },
    notes: { type: String, default: null },
    followUps: { type: [followUpSchema], default: undefined, select: false },
    products: { type: [leadProductSchema], default: [] },
    assignedTo: { type: leadAssigneeSchema, default: null },
    archivedAt: Date,
    archivedBy: String,
    websiteSubmissionDigest: String,
    websiteReceiptQueuedAt: Date,
    firstContactAt: Date,
    metadata: { type: Schema.Types.Mixed, default: {} },
    lastActivityAt: { type: Date, required: true, default: Date.now, index: true }
  },
  {
    collection: "leads",
    timestamps: true,
    versionKey: false
  }
);

leadSchema.index({ stage: 1, lastActivityAt: -1 });
leadSchema.index({ "assignedTo.uid": 1, stage: 1 });

export type LeadDocument = InferSchemaType<typeof leadSchema> & {
  _id: { toString(): string };
};

export const LeadModel = models.Lead || model("Lead", leadSchema);
