// app.js
// Clean, grouped inline text editor on top of a PDF.js viewer

// ---------- PDF.js worker config ----------
function configurePDFJS() {
    if (typeof pdfjsLib !== "undefined") {
        pdfjsLib.GlobalWorkerOptions.workerSrc =
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
        return true;
    }
    return false;
}

function isSafari() {
    const ua = navigator.userAgent.toLowerCase();
    return (
        ua.includes("safari") &&
        !ua.includes("chrome") &&
        !ua.includes("android")
    );
}

// Utility: throttle
function throttle(fn, wait = 100) {
    let last = 0;
    let timeout = null;
    let lastArgs = null;

    return function (...args) {
        const now = Date.now();
        const remaining = wait - (now - last);
        lastArgs = args;

        if (remaining <= 0) {
            if (timeout) {
                clearTimeout(timeout);
                timeout = null;
            }
            last = now;
            fn.apply(this, args);
        } else if (!timeout) {
            timeout = setTimeout(() => {
                last = Date.now();
                timeout = null;
                fn.apply(this, lastArgs);
            }, remaining);
        }
    };
}

// Utility: debounce
function debounce(fn, delay = 300) {
    let timeout = null;
    return function (...args) {
        if (timeout) clearTimeout(timeout);
        timeout = setTimeout(() => fn.apply(this, args), delay);
    };
}

// ---------- Main Viewer Class ----------
class PDFViewer {
    constructor() {
        this.pdfDoc = null;
        this.totalPages = 0;
        this.currentPage = 1;
        this.scale = 1;

        this.pageViews = []; // [{pageNum, wrapper, canvas}]
        this.pageCache = new Map(); // pageNum -> pdfPage

        // UI / DOM
        this.initElements();

        // Scroll + panning
        this.isPanning = false;
        this.panStartX = 0;
        this.panStartY = 0;
        this.scrollLeftStart = 0;
        this.scrollTopStart = 0;

        // For auto-scroll & current page detection
        this.handleScrollThrottled = throttle(
            this.updateCurrentPageFromScroll.bind(this),
            100
        );

        // Store original PDF data for saving
        this.originalPdfBytes = null;

        // Bind handlers
        this.onWindowResize = debounce(
            this.handleResizeViewport.bind(this),
            200
        );
    }

    // ----- Setup -----
    initElements() {
        this.fileInput = document.getElementById("fileInput");
        this.fileLabel = document.querySelector('label[for="fileInput"]');

        this.pdfViewer = document.getElementById("pdfViewer");
        this.pagesContainer = document.getElementById("pagesContainer");
        this.thumbnailContainer = document.getElementById("thumbnailContainer");
        this.thumbnailSidebar = document.getElementById("thumbnailSidebar");

        this.zoomLevel = document.getElementById("zoomLevel");
        this.pageInfo = document.getElementById("pageInfo");

        this.zoomInBtn = document.getElementById("zoomIn");
        this.zoomOutBtn = document.getElementById("zoomOut");
        this.fitWidthBtn = document.getElementById("fitWidth");
        this.fitPageBtn = document.getElementById("fitPage");
        this.toggleSidebarBtn = document.getElementById("toggleSidebar");

        this.saveBtn = document.getElementById("saveBtn");

        this.emptyState = document.getElementById("emptyState");
        this.loadingOverlay = document.getElementById("loading");

        // Attach event handlers
        this.attachEventHandlers();
    }

    attachEventHandlers() {
        // File input
        if (this.fileInput) {
            this.fileInput.addEventListener("change", (e) =>
                this.handleFileInput(e)
            );
        }

        // Zoom controls
        this.zoomInBtn?.addEventListener("click", () => this.zoomIn());
        this.zoomOutBtn?.addEventListener("click", () => this.zoomOut());
        this.fitWidthBtn?.addEventListener("click", () => this.fitWidth());
        this.fitPageBtn?.addEventListener("click", () => this.fitPage());

        // Sidebar
        this.toggleSidebarBtn?.addEventListener("click", () =>
            this.toggleSidebar()
        );

        // Scroll + panning
        if (this.pdfViewer) {
            this.pdfViewer.addEventListener("scroll", () =>
                this.handleScrollThrottled()
            );
            this.pdfViewer.addEventListener("mousedown", (e) =>
                this.handleMouseDown(e)
            );
            // Prevent browser zoom on wheel/pinch - handle zoom ourselves
            this.pdfViewer.addEventListener("wheel", (e) => {
                if (e.ctrlKey || e.metaKey) {
                    e.preventDefault();
                    const delta = e.deltaY > 0 ? -0.1 : 0.1;
                    this.applyScaleDelta(delta);
                }
            }, { passive: false });
            // Prevent pinch zoom
            let lastTouchDistance = 0;
            this.pdfViewer.addEventListener("touchstart", (e) => {
                if (e.touches.length === 2) {
                    e.preventDefault();
                    const touch1 = e.touches[0];
                    const touch2 = e.touches[1];
                    lastTouchDistance = Math.hypot(
                        touch2.clientX - touch1.clientX,
                        touch2.clientY - touch1.clientY
                    );
                }
            }, { passive: false });
            this.pdfViewer.addEventListener("touchmove", (e) => {
                if (e.touches.length === 2) {
                    e.preventDefault();
                    const touch1 = e.touches[0];
                    const touch2 = e.touches[1];
                    const distance = Math.hypot(
                        touch2.clientX - touch1.clientX,
                        touch2.clientY - touch1.clientY
                    );
                    if (lastTouchDistance > 0) {
                        const delta = (distance - lastTouchDistance) / 100;
                        this.applyScaleDelta(delta * 0.1);
                    }
                    lastTouchDistance = distance;
                }
            }, { passive: false });
            this.pdfViewer.addEventListener("touchend", () => {
                lastTouchDistance = 0;
            });
        }

        document.addEventListener("mousemove", (e) =>
            this.handleMouseMove(e)
        );
        document.addEventListener("mouseup", () => {
            this.isPanning = false;
            if (this.pdfViewer) {
                this.pdfViewer.classList.remove("panning");
            }
        });

        // Keyboard shortcuts
        document.addEventListener("keydown", (e) => this.handleKeyboard(e));

        // Save PDF
        this.saveBtn?.addEventListener("click", () => this.savePDF());

        // Convert to Excel
        const convertToExcelBtn = document.getElementById("convertToExcelBtn");
        convertToExcelBtn?.addEventListener("click", () => this.convertToExcel());

        // Resize
        window.addEventListener("resize", this.onWindowResize);
    }

    // ----- UI helpers -----
    showLoading() {
        if (this.loadingOverlay) {
            this.loadingOverlay.style.display = "flex";
        }
    }

    hideLoading() {
        if (this.loadingOverlay) {
            this.loadingOverlay.style.display = "none";
        }
    }

    showEmptyState() {
        if (this.emptyState) {
            this.emptyState.style.display = "flex";
        }
    }

    hideEmptyState() {
        if (this.emptyState) {
            this.emptyState.style.display = "none";
        }
    }

    updatePageInfo() {
        if (!this.pageInfo) return;
        if (!this.pdfDoc) {
            this.pageInfo.textContent = "";
            return;
        }
        this.pageInfo.textContent = `${this.currentPage} / ${this.totalPages}`;
    }

    updateZoomLevelDisplay() {
        if (!this.zoomLevel) return;
        this.zoomLevel.textContent = `${Math.round(this.scale * 100)}%`;
    }

    // ----- File handling -----
    handleFileInput(e) {
        const file = e.target.files[0];
        if (!file) return;

        if (this.fileLabel) {
            this.fileLabel.textContent = file.name;
        }

        const reader = new FileReader();
        reader.onload = async (ev) => {
            try {
                const buffer = ev.target.result;
                this.originalPdfBytes = new Uint8Array(buffer);
                await this.loadPDFData(this.originalPdfBytes);
            } catch (err) {
                console.error("Error in file reader onload:", err);
                this.hideLoading();
            }
        };
        reader.onerror = () => {
            console.error("FileReader error");
            alert("Failed to read file.");
            this.hideLoading();
            this.showEmptyState();
        };
        reader.readAsArrayBuffer(file);
    }

    async loadPDFData(pdfData) {
        try {
            if (!configurePDFJS()) {
                alert("PDF.js library not found.");
                this.hideLoading();
                return;
            }

            this.showLoading();
            this.hideEmptyState();

            // Ensure pdfData is in the correct format (Uint8Array or ArrayBuffer)
            const data = pdfData instanceof Uint8Array ? pdfData : new Uint8Array(pdfData);
            const loadingTask = pdfjsLib.getDocument({ data: data });
            this.pdfDoc = await loadingTask.promise;

            // PDF document loaded successfully - continue with rendering
            this.totalPages = this.pdfDoc.numPages;
            this.currentPage = 1;

            this.scale = 1;
            this.pageViews = [];
            this.pageCache.clear();

            if (this.pagesContainer) {
                this.pagesContainer.innerHTML = "";
            }

            try {
                await this.renderAllPages(false);
                await this.renderThumbnails();
            } catch (renderErr) {
                // Rendering errors are non-fatal - PDF is loaded, just log the issue
                console.warn("Rendering had issues but PDF is loaded:", renderErr);
            }

            this.updatePageInfo();
            this.updateZoomLevelDisplay();
            
            // Successfully loaded - ensure empty state is hidden
            this.hideEmptyState();
        } catch (err) {
            console.error("Error loading PDF:", err);
            // Only show error if PDF document itself failed to load
            if (!this.pdfDoc) {
                alert("Failed to load PDF.");
                this.showEmptyState();
            } else {
                // PDF loaded but something else failed - don't show error, just log
                console.warn("PDF loaded but encountered an issue:", err);
                this.hideEmptyState(); // Still hide empty state since PDF is loaded
            }
        } finally {
            // Always hide loading overlay, even if there's an error
            this.hideLoading();
        }
    }

    async getPage(pageNum) {
        if (this.pageCache.has(pageNum)) {
            return this.pageCache.get(pageNum);
        }
        const page = await this.pdfDoc.getPage(pageNum);
        this.pageCache.set(pageNum, page);
        return page;
    }

    // ----- Rendering -----
    async renderAllPages(preserveScroll = true) {
        if (!this.pdfDoc || !this.pagesContainer || !this.pdfViewer) return;

        let scrollTop = 0;
        let scrollRatio = 0;
        if (preserveScroll && this.pdfViewer.scrollHeight > 0) {
            scrollTop = this.pdfViewer.scrollTop;
            scrollRatio = scrollTop / this.pdfViewer.scrollHeight;
        }

        this.pagesContainer.innerHTML = "";
        this.pageViews = [];

        for (let pageNum = 1; pageNum <= this.totalPages; pageNum++) {
            const page = await this.getPage(pageNum);
            const viewport = page.getViewport({ scale: this.scale });

            const wrapper = document.createElement("div");
            wrapper.className = "pdf-page";
            wrapper.style.position = "relative";
            wrapper.style.margin = "0 auto 20px";

            const canvas = document.createElement("canvas");
            const ctx = canvas.getContext("2d");

            const dpr = window.devicePixelRatio || 1;
            canvas.width = viewport.width * dpr;
            canvas.height = viewport.height * dpr;
            canvas.style.width = `${viewport.width}px`;
            canvas.style.height = `${viewport.height}px`;
            ctx.scale(dpr, dpr);

            wrapper.appendChild(canvas);

            const label = document.createElement("div");
            label.className = "pdf-page-label";
            label.textContent = `Page ${pageNum}`;
            wrapper.appendChild(label);

            this.pagesContainer.appendChild(wrapper);

            const view = { pageNum, wrapper, canvas };
            this.pageViews.push(view);

            const renderContext = {
                canvasContext: ctx,
                viewport: viewport,
            };
            await page.render(renderContext).promise;
        }

        if (preserveScroll) {
            requestAnimationFrame(() => {
                if (this.pdfViewer.scrollHeight > 0) {
                    this.pdfViewer.scrollTop =
                        scrollRatio * this.pdfViewer.scrollHeight;
                } else {
                    this.pdfViewer.scrollTop = scrollTop;
                }
            });
        }

        this.updateCurrentPageFromScroll();
    }

    async renderThumbnails() {
        if (!this.pdfDoc || !this.thumbnailContainer) return;
        this.thumbnailContainer.innerHTML = "";

        for (let pageNum = 1; pageNum <= this.totalPages; pageNum++) {
            const page = await this.getPage(pageNum);
            const viewport = page.getViewport({ scale: 0.3 });

            const item = document.createElement("div");
            item.className = "thumbnail-item";
            item.dataset.page = pageNum;

            const canvas = document.createElement("canvas");
            const ctx = canvas.getContext("2d");
            canvas.width = viewport.width;
            canvas.height = viewport.height;
            canvas.style.width = `${viewport.width}px`;
            canvas.style.height = `${viewport.height}px`;

            item.appendChild(canvas);

            const label = document.createElement("div");
            label.className = "thumbnail-label";
            label.textContent = pageNum;
            item.appendChild(label);

            this.thumbnailContainer.appendChild(item);

            const renderContext = {
                canvasContext: ctx,
                viewport: viewport,
            };
            await page.render(renderContext).promise;

            item.addEventListener("click", () => {
                this.goToPage(pageNum);
            });
        }
    }

    // ----- Save -----
    async savePDF() {
        if (!this.originalPdfBytes) {
            alert("No PDF loaded.");
            return;
        }

        // Download the original PDF
        const blob = new Blob([this.originalPdfBytes], { type: "application/pdf" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "document.pdf";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    // ----- Convert to Excel -----
    async convertToExcel() {
        if (!this.pdfDoc) {
            alert("No PDF loaded.");
            return;
        }

        if (typeof XLSX === "undefined") {
            alert("Excel library not loaded. Please refresh the page.");
            return;
        }

        try {
            this.showLoading();
            
            // Create workbook
            const workbook = XLSX.utils.book_new();
            
            // Extract text from each page
            for (let pageNum = 1; pageNum <= this.totalPages; pageNum++) {
                const page = await this.pdfDoc.getPage(pageNum);
                const textContent = await page.getTextContent();
                
                // Extract text items
                const textItems = textContent.items.map(item => item.str || "");
                const fullText = textItems.join(" ");
                
                // Split text into lines for better Excel formatting
                const lines = fullText.split(/\n+/).filter(line => line.trim().length > 0);
                
                // Create worksheet data
                const worksheetData = [];
                worksheetData.push([`Page ${pageNum}`]);
                worksheetData.push([]); // Empty row
                
                // Add text lines
                lines.forEach(line => {
                    worksheetData.push([line.trim()]);
                });
                
                // Create worksheet
                const worksheet = XLSX.utils.aoa_to_sheet(worksheetData);
                
                // Set column width
                worksheet['!cols'] = [{ wch: 100 }];
                
                // Add worksheet to workbook
                const sheetName = `Page ${pageNum}`;
                XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
            }
            
            // Generate Excel file
            const excelBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
            
            // Download
            const blob = new Blob([excelBuffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = "pdf_export.xlsx";
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            
            this.hideLoading();
        } catch (err) {
            console.error("Error converting to Excel:", err);
            alert(`Failed to convert PDF to Excel: ${err.message || "Unknown error"}`);
            this.hideLoading();
        }
    }

    // ----- Sidebar -----
    toggleSidebar() {
        if (!this.thumbnailSidebar) return;
        const visible =
            this.thumbnailSidebar.classList.toggle("sidebar-hidden");
        if (this.toggleSidebarBtn) {
            this.toggleSidebarBtn.textContent = visible ? "»" : "«";
        }
    }

    // ----- Resize handling -----
    async handleResizeViewport() {
        if (!this.pdfDoc) return;
        await this.renderAllPages(true);
    }
}

// ---------- Merge PDF Manager ----------
class PDFMerger {
    constructor() {
        this.mergeModal = document.getElementById("mergeModal");
        this.mergeBtn = document.getElementById("mergeBtn");
        this.closeMergeModal = document.getElementById("closeMergeModal");
        this.mergeFileInput = document.getElementById("mergeFileInput");
        this.mergeFileList = document.getElementById("mergeFileList");
        this.mergePagesGrid = document.getElementById("mergePagesGrid");
        this.mergePdfsBtn = document.getElementById("mergePdfsBtn");

        console.log("PDFMerger constructor - elements found:", {
            mergeModal: !!this.mergeModal,
            mergeBtn: !!this.mergeBtn,
            closeMergeModal: !!this.closeMergeModal,
            mergeFileInput: !!this.mergeFileInput,
            mergeFileList: !!this.mergeFileList,
            mergePagesGrid: !!this.mergePagesGrid,
            mergePdfsBtn: !!this.mergePdfsBtn
        });

        this.loadedPdfs = []; // [{file, name, pdfDoc, pages: [{pageNum, pdfDoc, page}]}]
        this.pageThumbnails = []; // [{id, fileIndex, pageNum, pdfDoc, page, element}]

        this.draggedElement = null;
        this.dragOverElement = null;

        this.attachMergeHandlers();
    }

    attachMergeHandlers() {
        console.log("attachMergeHandlers called");
        console.log("mergeBtn:", this.mergeBtn);
        console.log("mergeModal:", this.mergeModal);
        
        if (!this.mergeBtn) {
            console.error("Merge button not found in attachMergeHandlers");
            // Try to find it again
            this.mergeBtn = document.getElementById("mergeBtn");
            if (!this.mergeBtn) {
                console.error("Merge button still not found after retry");
                return;
            }
            console.log("Merge button found on retry");
        }
        if (!this.mergeModal) {
            console.error("Merge modal not found");
            return;
        }
        
        console.log("Attaching merge button handler to:", this.mergeBtn);
        const self = this;
        
        // Clear any existing onclick
        this.mergeBtn.onclick = null;
        
        // Add click handler with capture phase
        this.mergeBtn.addEventListener("click", function(e) {
            console.log("CLICK EVENT FIRED on merge button!");
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            console.log("Opening modal...");
            self.openMergeModal();
            return false;
        }, true); // Use capture phase
        
        // Also set onclick as backup
        this.mergeBtn.onclick = function(e) {
            console.log("ONCLICK FIRED on merge button!");
            e.preventDefault();
            e.stopPropagation();
            self.openMergeModal();
            return false;
        };
        
        console.log("Handlers attached. Button:", this.mergeBtn);
        
        this.closeMergeModal?.addEventListener("click", () => this.closeMergeModalFunc());
        this.mergeFileInput?.addEventListener("change", (e) => this.handleMergeFileInput(e));
        this.mergePdfsBtn?.addEventListener("click", () => this.mergePDFs());

        // Close modal on outside click
        this.mergeModal?.addEventListener("click", (e) => {
            if (e.target === this.mergeModal) {
                this.closeMergeModalFunc();
            }
        });

        // Close on Escape key
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && this.mergeModal?.classList.contains("active")) {
                this.closeMergeModalFunc();
            }
        });
    }

    openMergeModal() {
        console.log("=== openMergeModal called ===");
        console.log("this.mergeModal:", this.mergeModal);
        
        // Try to get modal again if it's null
        if (!this.mergeModal) {
            this.mergeModal = document.getElementById("mergeModal");
            console.log("Retrieved modal:", this.mergeModal);
        }
        
        if (this.mergeModal) {
            console.log("Adding 'active' class to modal");
            this.mergeModal.classList.add("active");
            document.body.style.overflow = "hidden"; // Prevent background scrolling
            
            const computedStyle = window.getComputedStyle(this.mergeModal);
            console.log("Modal classes:", this.mergeModal.className);
            console.log("Modal display:", computedStyle.display);
            console.log("Modal visibility:", computedStyle.visibility);
            console.log("Modal opacity:", computedStyle.opacity);
            console.log("Modal z-index:", computedStyle.zIndex);
            
            // Force display if needed
            if (computedStyle.display === "none") {
                console.log("Modal display is none, forcing to flex");
                this.mergeModal.style.display = "flex";
            }
        } else {
            console.error("Merge modal element is null - cannot open");
        }
        console.log("=== end openMergeModal ===");
    }

    closeMergeModalFunc() {
        if (this.mergeModal) {
            this.mergeModal.classList.remove("active");
            document.body.style.overflow = ""; // Restore scrolling
        }
    }

    async handleMergeFileInput(e) {
        const files = Array.from(e.target.files);
        if (files.length === 0) return;

        for (const file of files) {
            await this.loadPDFForMerge(file);
        }

        this.updateFileList();
        await this.renderAllThumbnails();
    }

    async loadPDFForMerge(file) {
        try {
            const arrayBuffer = await file.arrayBuffer();
            // Create a copy of the buffer to prevent detachment issues
            const bufferCopy = arrayBuffer.slice(0);
            const uint8Array = new Uint8Array(bufferCopy);

            if (!configurePDFJS()) {
                alert("PDF.js library not found.");
                return;
            }

            const loadingTask = pdfjsLib.getDocument({ data: uint8Array });
            const pdfDoc = await loadingTask.promise;
            const numPages = pdfDoc.numPages;

            const pages = [];
            for (let pageNum = 1; pageNum <= numPages; pageNum++) {
                const page = await pdfDoc.getPage(pageNum);
                pages.push({ pageNum, pdfDoc, page });
            }

            // Store both the ArrayBuffer and Uint8Array to prevent detachment
            this.loadedPdfs.push({
                file,
                name: file.name,
                pdfDoc,
                pages,
                arrayBuffer: bufferCopy, // Store the ArrayBuffer copy
                uint8Array: uint8Array,
            });
        } catch (err) {
            console.error("Error loading PDF for merge:", err);
            alert(`Failed to load PDF: ${file.name}`);
        }
    }

    updateFileList() {
        if (!this.mergeFileList) return;

        this.mergeFileList.innerHTML = "";
        this.loadedPdfs.forEach((pdf, index) => {
            const item = document.createElement("div");
            item.className = "merge-file-item";
            item.innerHTML = `
                <span>${pdf.name}</span>
                <button class="remove-file" data-index="${index}">×</button>
            `;
            item.querySelector(".remove-file").addEventListener("click", () => {
                this.removePDF(index);
            });
            this.mergeFileList.appendChild(item);
        });
    }

    removePDF(index) {
        this.loadedPdfs.splice(index, 1);
        this.updateFileList();
        this.renderAllThumbnails();
    }

    async renderAllThumbnails() {
        if (!this.mergePagesGrid) return;

        this.pageThumbnails = [];
        this.mergePagesGrid.innerHTML = "";

        let thumbnailIndex = 0;
        for (let fileIndex = 0; fileIndex < this.loadedPdfs.length; fileIndex++) {
            const pdf = this.loadedPdfs[fileIndex];
            for (let pageIndex = 0; pageIndex < pdf.pages.length; pageIndex++) {
                const pageData = pdf.pages[pageIndex];
                const thumbnailId = `thumb-${fileIndex}-${pageData.pageNum}`;

                const thumbnail = await this.createThumbnail(
                    thumbnailId,
                    fileIndex,
                    pageData.pageNum,
                    pageData.pdfDoc,
                    pageData.page,
                    pdf.name,
                    thumbnailIndex + 1
                );

                this.pageThumbnails.push({
                    id: thumbnailId,
                    fileIndex,
                    pageNum: pageData.pageNum,
                    pdfDoc: pageData.pdfDoc,
                    page: pageData.page,
                    element: thumbnail,
                });

                this.mergePagesGrid.appendChild(thumbnail);
                thumbnailIndex++;
            }
        }

        this.attachDragAndDrop();
        this.mergePdfsBtn.disabled = this.pageThumbnails.length === 0;
    }

    async createThumbnail(id, fileIndex, pageNum, pdfDoc, page, fileName, orderNumber) {
        const viewport = page.getViewport({ scale: 0.3 });

        const container = document.createElement("div");
        container.className = "merge-page-thumbnail";
        container.id = id;
        container.draggable = true;
        container.dataset.thumbnailId = id;

        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;

        const renderContext = {
            canvasContext: ctx,
            viewport: viewport,
        };
        await page.render(renderContext).promise;

        container.appendChild(canvas);

        const pageNumber = document.createElement("div");
        pageNumber.className = "merge-page-number";
        pageNumber.textContent = orderNumber;
        container.appendChild(pageNumber);

        const sourceLabel = document.createElement("div");
        sourceLabel.className = "merge-page-source";
        sourceLabel.textContent = fileName.length > 12 ? fileName.substring(0, 10) + "..." : fileName;
        container.appendChild(sourceLabel);

        const pageInfo = document.createElement("div");
        pageInfo.className = "merge-page-info";
        pageInfo.textContent = `Page ${pageNum}`;
        container.appendChild(pageInfo);

        return container;
    }

    attachDragAndDrop() {
        const thumbnails = this.mergePagesGrid.querySelectorAll(".merge-page-thumbnail");
        thumbnails.forEach((thumbnail) => {
            thumbnail.addEventListener("dragstart", (e) => this.handleDragStart(e));
            thumbnail.addEventListener("dragend", (e) => this.handleDragEnd(e));
            thumbnail.addEventListener("dragover", (e) => this.handleDragOver(e));
            thumbnail.addEventListener("dragleave", (e) => this.handleDragLeave(e));
            thumbnail.addEventListener("drop", (e) => this.handleDrop(e));
        });
    }

    handleDragStart(e) {
        this.draggedElement = e.target;
        e.target.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/html", e.target.id);
    }

    handleDragEnd(e) {
        e.target.classList.remove("dragging");
        const thumbnails = this.mergePagesGrid.querySelectorAll(".merge-page-thumbnail");
        thumbnails.forEach((thumb) => thumb.classList.remove("drag-over"));
    }

    handleDragOver(e) {
        if (e.preventDefault) {
            e.preventDefault();
        }
        e.dataTransfer.dropEffect = "move";

        const target = e.target.closest(".merge-page-thumbnail");
        if (target && target !== this.draggedElement) {
            target.classList.add("drag-over");
            this.dragOverElement = target;
        }
        return false;
    }

    handleDragLeave(e) {
        const target = e.target.closest(".merge-page-thumbnail");
        if (target) {
            target.classList.remove("drag-over");
        }
    }

    handleDrop(e) {
        if (e.stopPropagation) {
            e.stopPropagation();
        }

        e.preventDefault();

        const target = e.target.closest(".merge-page-thumbnail");
        if (!target || !this.draggedElement || target === this.draggedElement) {
            return false;
        }

        const draggedId = this.draggedElement.id;
        const targetId = target.id;

        const draggedIndex = this.pageThumbnails.findIndex((t) => t.id === draggedId);
        const targetIndex = this.pageThumbnails.findIndex((t) => t.id === targetId);

        if (draggedIndex === -1 || targetIndex === -1) return;
        
        // If dropping on the same position, do nothing
        if (draggedIndex === targetIndex) {
            target.classList.remove("drag-over");
            return false;
        }

        // Remove dragged item from its current position
        const [draggedItem] = this.pageThumbnails.splice(draggedIndex, 1);
        
        // Calculate insertion index: insert at target position
        // If dragging forward (draggedIndex < targetIndex), we need to adjust 
        // because we removed an item before the target
        let insertIndex = targetIndex;
        if (draggedIndex < targetIndex) {
            insertIndex = targetIndex - 1;
        }
        
        // Insert at the calculated position (this pushes target and everything after forward)
        this.pageThumbnails.splice(insertIndex, 0, draggedItem);

        // Reorder DOM to match the array order
        // Clear and rebuild the grid to ensure correct order
        this.mergePagesGrid.innerHTML = "";
        this.pageThumbnails.forEach((thumb) => {
            this.mergePagesGrid.appendChild(thumb.element);
        });

        // Re-attach drag handlers to all thumbnails
        this.attachDragAndDrop();

        // Update page numbers to reflect new order
        this.updateThumbnailNumbers();

        target.classList.remove("drag-over");
        return false;
    }

    updateThumbnailNumbers() {
        this.pageThumbnails.forEach((thumb, index) => {
            const numberEl = thumb.element.querySelector(".merge-page-number");
            if (numberEl) {
                numberEl.textContent = index + 1;
            }
        });
    }

    async mergePDFs() {
        if (this.pageThumbnails.length === 0) {
            alert("No pages to merge.");
            return;
        }

        // Check if PDFLib is available
        if (typeof PDFLib === "undefined") {
            alert("PDF-lib library not loaded. Please refresh the page.");
            console.error("PDFLib is not defined");
            return;
        }

        try {
            this.mergePdfsBtn.disabled = true;
            this.mergePdfsBtn.textContent = "Merging...";

            const { PDFDocument } = PDFLib;
            const mergedPdf = await PDFDocument.create();

            console.log(`Merging ${this.pageThumbnails.length} pages...`);

            for (let i = 0; i < this.pageThumbnails.length; i++) {
                const thumbnail = this.pageThumbnails[i];
                const pdfData = this.loadedPdfs[thumbnail.fileIndex];
                
                if (!pdfData) {
                    throw new Error(`PDF data missing for file index ${thumbnail.fileIndex}`);
                }
                
                if (!pdfData.file) {
                    throw new Error(`File object missing for ${pdfData.name}. Please reload the PDF.`);
                }

                console.log(`Copying page ${thumbnail.pageNum} from ${pdfData.name}...`);
                
                try {
                    // Re-read the file fresh to avoid any buffer detachment issues
                    // This is the most reliable way to ensure the buffer is never detached
                    const fileArrayBuffer = await pdfData.file.arrayBuffer();
                    const sourcePdf = await PDFDocument.load(fileArrayBuffer);
                    const pageIndex = thumbnail.pageNum - 1;
                    const pageCount = sourcePdf.getPageCount();
                    
                    console.log(`PDF ${pdfData.name} has ${pageCount} pages, accessing page index ${pageIndex}`);
                    
                    if (pageIndex < 0 || pageIndex >= pageCount) {
                        throw new Error(`Invalid page number ${thumbnail.pageNum} (index ${pageIndex}) for PDF ${pdfData.name} which has ${pageCount} pages`);
                    }
                    
                    const [copiedPage] = await mergedPdf.copyPages(sourcePdf, [pageIndex]);
                    mergedPdf.addPage(copiedPage);
                    console.log(`Successfully copied page ${thumbnail.pageNum}`);
                } catch (pageError) {
                    console.error(`Error copying page ${thumbnail.pageNum} from ${pdfData.name}:`, pageError);
                    console.error("Error details:", {
                        pageNum: thumbnail.pageNum,
                        fileIndex: thumbnail.fileIndex,
                        fileName: pdfData.name,
                        error: pageError.message,
                        stack: pageError.stack
                    });
                    throw new Error(`Failed to copy page ${thumbnail.pageNum} from ${pdfData.name}: ${pageError.message}`);
                }
            }

            console.log("Saving merged PDF...");
            const mergedPdfBytes = await mergedPdf.save();
            
            console.log("Creating download...");
            const blob = new Blob([mergedPdfBytes], { type: "application/pdf" });
            const url = URL.createObjectURL(blob);

            const a = document.createElement("a");
            a.href = url;
            a.download = "merged.pdf";
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);

            // Load merged PDF into viewer
            if (window.__pdfViewer) {
                console.log("Loading merged PDF into viewer...");
                await window.__pdfViewer.loadPDFData(mergedPdfBytes);
                this.closeMergeModalFunc();
            }

            this.mergePdfsBtn.textContent = "Merge PDFs";
            this.mergePdfsBtn.disabled = false;
            console.log("Merge completed successfully!");
        } catch (err) {
            console.error("Error merging PDFs:", err);
            console.error("Error stack:", err.stack);
            alert(`Failed to merge PDFs: ${err.message || "Unknown error"}. Check console for details.`);
            this.mergePdfsBtn.textContent = "Merge PDFs";
            this.mergePdfsBtn.disabled = false;
        }
    }
}

// ---------- Initialize ----------
document.addEventListener("DOMContentLoaded", () => {
    try {
        const viewer = new PDFViewer();
        window.__pdfViewer = viewer;

        const merger = new PDFMerger();
        window.__pdfMerger = merger;
        console.log("PDFMerger initialized", merger);
        
        // Test if button exists and can be clicked
        const testBtn = document.getElementById("mergeBtn");
        if (testBtn) {
            console.log("Merge button found in DOM:", testBtn);
            // Direct test - try opening modal via global function
            window.openMergeModal = () => {
                merger.openMergeModal();
            };
            
            // Also add a direct handler as ultimate fallback
            setTimeout(() => {
                const btn = document.getElementById("mergeBtn");
                if (btn && !btn.hasAttribute("data-handler-attached")) {
                    btn.setAttribute("data-handler-attached", "true");
                    btn.addEventListener("click", (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        console.log("Fallback handler - opening modal");
                        merger.openMergeModal();
                        return false;
                    });
                    console.log("Fallback handler attached to merge button");
                }
            }, 100);
        } else {
            console.error("Merge button NOT found in DOM after initialization");
        }
    } catch (error) {
        console.error("Error initializing PDF viewer/merger:", error);
        console.error(error.stack);
    }
});
