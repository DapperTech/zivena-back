import type { PipelineStage } from "mongoose";
import type { AuthUser } from "../../shared/auth/types";
import { ValidationAppError } from "../../shared/errors/AppError";
import { QuotationModel } from "../quotations/quotation.model";
import type { SalesFilters, SalesQuery } from "./sales-report.dto";

type SaleRow = {
  id: string;
  folio: string;
  revision: number;
  contactName: string;
  company?: string;
  ownerId: string | null;
  ownerName: string;
  source: "manual" | "website";
  soldAt: Date;
  estimatedDate: boolean;
  currency: string;
  subtotal: number;
  total: number;
};

type CurrencyTotal = { currency: string; count: number; subtotal: number; total: number };
type ReportOwner = { id: string; name: string };
type SalesDashboard = {
  rows: SaleRow[];
  totals: CurrencyTotal[];
  members: ReportOwner[];
  byOwner: (CurrencyTotal & { ownerId: string | null; ownerName: string })[];
};

const MAX_EXPORT_ROWS = 10_000;
const TIME_ZONE = "America/Cancun";
const reportDay = (date: string) => ({
  $dateFromString: { dateString: date, format: "%Y-%m-%d", timezone: TIME_ZONE }
});
const isAdmin = (user: AuthUser) => user.roles?.includes("admin") ?? false;

function saleStages(filters: SalesFilters, user: AuthUser): PipelineStage[] {
  return [
    {
      $match: {
        ...(!isAdmin(user) && { "assignedTo.uid": user.uid }),
        ...(filters.source && { source: filters.source }),
        $or: [{ status: "approved" }, { "events.status": "approved" }]
      }
    },
    {
      $set: {
        approval: {
          $last: {
            $filter: {
              input: { $ifNull: ["$events", []] },
              cond: { $and: [{ $eq: ["$$this.status", "approved"] }, { $eq: [{ $type: "$$this.at" }, "date"] }] }
            }
          }
        }
      }
    },
    {
      $set: {
        soldAt: { $ifNull: ["$approval.at", { $cond: [{ $eq: ["$status", "approved"] }, "$updatedAt", null] }] },
        approvedRevision: { $ifNull: ["$approval.revision", "$revision", 1] }
      }
    },
    {
      $match: {
        $expr: {
          $and: [
            { $gte: ["$soldAt", reportDay(filters.from)] },
            { $lt: ["$soldAt", { $dateAdd: { startDate: reportDay(filters.to), unit: "day", amount: 1, timezone: TIME_ZONE } }] }
          ]
        }
      }
    },
    {
      $set: {
        approvedDocument: {
          $first: {
            $filter: {
              input: { $ifNull: ["$revisions", []] },
              cond: { $eq: ["$$this.number", "$approvedRevision"] }
            }
          }
        }
      }
    },
    {
      $match: {
        $expr: {
          $or: [
            { $eq: [{ $type: "$approvedDocument.document" }, "object"] },
            { $eq: ["$approvedRevision", { $ifNull: ["$revision", 1] }] }
          ]
        }
      }
    },
    {
      $project: {
        _id: 0,
        id: { $toString: "$_id" },
        folio: 1,
        revision: "$approvedRevision",
        contactName: { $ifNull: ["$approvedDocument.document.contact.name", "$contact.name"] },
        company: {
          $cond: [
            { $eq: [{ $type: "$approvedDocument.document" }, "object"] },
            "$approvedDocument.document.contact.company",
            "$contact.company"
          ]
        },
        ownerId: { $ifNull: ["$assignedTo.uid", null] },
        ownerName: { $ifNull: ["$assignedTo.name", "Sin responsable"] },
        source: 1,
        soldAt: 1,
        estimatedDate: { $ifNull: ["$approval.estimatedAt", { $eq: [{ $type: "$approval.at" }, "missing"] }] },
        currency: { $ifNull: ["$approvedDocument.document.currency", "$currency", "MXN"] },
        subtotal: { $ifNull: ["$approvedDocument.document.subtotal", "$subtotal"] },
        total: { $ifNull: ["$approvedDocument.document.total", "$total"] }
      }
    }
  ];
}

const sortSales: PipelineStage.Sort = { $sort: { soldAt: -1, id: 1 } };
const ownerFilter = (owner: string | undefined): PipelineStage.Match[] =>
  owner ? [{ $match: { ownerId: owner === "unassigned" ? null : owner } }] : [];

export async function salesReport(query: SalesQuery, user: AuthUser) {
  const owner = ownerFilter(query.owner);
  const [dashboard] = await QuotationModel.aggregate<SalesDashboard>([
    ...saleStages(query, user),
    {
      $facet: {
        rows: [...owner, sortSales, { $skip: (query.page - 1) * query.limit }, { $limit: query.limit }],
        totals: [
          ...owner,
          { $group: { _id: "$currency", count: { $sum: 1 }, subtotal: { $sum: "$subtotal" }, total: { $sum: "$total" } } },
          { $sort: { _id: 1 } },
          { $project: { _id: 0, currency: "$_id", count: 1, subtotal: { $round: ["$subtotal", 2] }, total: { $round: ["$total", 2] } } }
        ],
        members: [
          { $group: { _id: "$ownerId", name: { $first: "$ownerName" } } },
          { $sort: { name: 1, _id: 1 } },
          { $project: { _id: 0, id: { $ifNull: ["$_id", "unassigned"] }, name: 1 } }
        ],
        byOwner: [
          ...owner,
          { $group: {
            _id: { ownerId: "$ownerId", currency: "$currency" }, ownerName: { $first: "$ownerName" },
            count: { $sum: 1 }, subtotal: { $sum: "$subtotal" }, total: { $sum: "$total" }
          } },
          { $sort: { ownerName: 1, "_id.currency": 1, "_id.ownerId": 1 } },
          { $project: {
            _id: 0, ownerId: "$_id.ownerId", ownerName: 1, currency: "$_id.currency", count: 1,
            subtotal: { $round: ["$subtotal", 2] }, total: { $round: ["$total", 2] }
          } }
        ]
      }
    }
  ]);
  const total = dashboard.totals.reduce((sum, currency) => sum + currency.count, 0);
  return { ...dashboard, pagination: { page: query.page, limit: query.limit, total } };
}

export async function salesExport(filters: SalesFilters, user: AuthUser): Promise<SaleRow[]> {
  const rows = await QuotationModel.aggregate<SaleRow>([
    ...saleStages(filters, user), ...ownerFilter(filters.owner), sortSales, { $limit: MAX_EXPORT_ROWS + 1 }
  ]);
  if (rows.length > MAX_EXPORT_ROWS) {
    throw new ValidationAppError("Sales report export exceeds the row limit", { maxRows: MAX_EXPORT_ROWS });
  }
  return rows;
}
