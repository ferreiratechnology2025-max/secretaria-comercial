declare module "pdf-parse" {
  interface PdfResult {
    text?: string;
    numpages?: number;
  }

  function pdfParse(data: Buffer): Promise<PdfResult>;
  export default pdfParse;
}
