// Product docs entry. Spark has no hosted docs site, so the URL is empty and every Docs menu entry hides.
// Put a real URL here to bring the entries back.
export const SPARK_PRODUCT_DOCS_URL: string = "";
export const SPARK_PRODUCT_DOCS_AVAILABLE: boolean = SPARK_PRODUCT_DOCS_URL.length > 0;

// Community and feedback entries. Spark has no hosted community page or feedback server
// (the vendor feedback origin is off and config/default.json has no community URL), so these
// Help-menu entries would do nothing or fail. Set true once you have your own endpoints.
export const SPARK_FEEDBACK_AVAILABLE: boolean = false;
