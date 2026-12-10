import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";

export async function uniqueInvoicePdf(unique: string): Promise<{ file: string; invoiceNumber: string }> {
  const invoiceNumber = `E2E-${unique}`;
  const doc = new PDFDocument({ size: "A4", margin: 0 });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const finished = new Promise<void>((resolve) => doc.on("end", () => resolve()));
  doc.font("Helvetica-Bold").fontSize(20).fillColor("#111").text("INVOICE", 50, 60);
  doc.font("Helvetica").fontSize(11).fillColor("#111");
  doc.text("Supplier: Playwright Verification Ltd", 50, 110);
  doc.text("Bill to: Northwind Shared Services", 50, 130);
  doc.text(`Invoice number: ${invoiceNumber}`, 50, 160);
  doc.text("Invoice date: 2026-03-14", 50, 178);
  doc.text("Due date: 2026-04-13", 50, 196);
  doc.text("Description", 50, 250);
  doc.text("Qty", 315, 250, { width: 55, align: "right" });
  doc.text("Unit price", 385, 250, { width: 70, align: "right" });
  doc.text("Amount", 470, 250, { width: 75, align: "right" });
  doc.moveTo(50, 258).lineTo(545, 258).strokeColor("#999").stroke();
  doc.text("Acceptance test widget", 50, 270);
  doc.text("5", 315, 270, { width: 55, align: "right" });
  doc.text("40.00", 385, 270, { width: 70, align: "right" });
  doc.text("200.00", 470, 270, { width: 75, align: "right" });
  doc.text("Subtotal", 350, 500);
  doc.text("200.00 EUR", 430, 500, { width: 115, align: "right" });
  doc.text("VAT 20%", 350, 520);
  doc.text("40.00 EUR", 430, 520, { width: 115, align: "right" });
  doc.font("Helvetica-Bold").text("Total due", 350, 545);
  doc.text("240.00 EUR", 430, 545, { width: 115, align: "right" });
  doc.font("Helvetica").text("Payment terms: Net 30", 50, 600);
  doc.end();
  await finished;

  const dir = path.resolve("test-results/artifacts");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${invoiceNumber}.pdf`);
  fs.writeFileSync(file, Buffer.concat(chunks));
  return { file, invoiceNumber };
}

export const CREDENTIALS = {
  northwindAdmin: { email: "admin@northwind.test", password: "Demo-Passw0rd!2026" },
  northwindReviewer: { email: "reviewer@northwind.test", password: "Demo-Passw0rd!2026" },
  contoso: { email: "admin@contoso.test", password: "Demo-Passw0rd!2026" },
};
