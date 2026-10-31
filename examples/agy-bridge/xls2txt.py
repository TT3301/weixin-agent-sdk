import sys, xlrd

src, dst = sys.argv[1], sys.argv[2]
wb = xlrd.open_workbook(src, formatting_info=False)
with open(dst, "w", encoding="utf-8") as out:
    for sh in wb.sheets():
        out.write(f"=== 工作表: {sh.name} ({sh.nrows} 行 x {sh.ncols} 列) ===\n")
        for r in range(sh.nrows):
            cells = []
            for c in range(sh.ncols):
                cell = sh.cell(r, c)
                v = cell.value
                if cell.ctype == xlrd.XL_CELL_DATE:
                    try:
                        v = xlrd.xldate_as_datetime(v, wb.datemode).isoformat(sep=" ")
                    except Exception:
                        pass
                elif cell.ctype == xlrd.XL_CELL_NUMBER and float(v).is_integer():
                    v = int(v)
                s = str(v).replace("\t", " ").replace("\n", "\\n")
                cells.append(s)
            out.write("\t".join(cells).rstrip("\t") + "\n")
        out.write("\n")
