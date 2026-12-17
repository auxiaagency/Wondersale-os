import base64
import io
from decimal import Decimal
from typing import Any, Dict

import barcode
from barcode.writer import ImageWriter
from django.utils import timezone
from PIL import Image, ImageDraw, ImageFont

from delivery.models import DeliveryShipment


def generate_awb_barcode_image(awb_number: str) -> io.BytesIO:
    """
    Generates a crisp Code 128 PNG barcode for the shipment AWB number
    suitable for 4x6 thermal shipping receipt printing.
    """
    clean_awb = str(awb_number or '').strip()
    if not clean_awb:
        raise ValueError("AWB number is required to generate barcode.")

    code128 = barcode.get_barcode_class('code128')
    writer = ImageWriter()
    barcode_inst = code128(clean_awb, writer=writer)

    buf = io.BytesIO()
    barcode_inst.write(
        buf,
        options={
            'module_width': 0.34,
            'module_height': 13.0,
            'quiet_zone': 2.5,
            'font_size': 10,
            'text_distance': 3.5,
            'write_text': False,
            'dpi': 300,
        },
    )
    buf.seek(0)
    return buf


def build_delivery_receipt_context(shipment: DeliveryShipment) -> Dict[str, Any]:
    """
    Returns all standard 4x6 inch store delivery receipt fields for an approved shipment.
    """
    order = shipment.website_order
    wh = shipment.warehouse
    store = wh.store
    addr = order.delivery_address if isinstance(order.delivery_address, dict) else {}

    recipient_name = (
        addr.get('fullName')
        or addr.get('full_name')
        or addr.get('name')
        or getattr(order.customer, 'name', '')
        or 'Customer'
    )
    recipient_phone = addr.get('mobile') or addr.get('phone') or getattr(order.customer, 'mobile', '') or ''
    alt_phone = addr.get('alternatePhone') or addr.get('alternate_phone') or ''
    line1 = (
        addr.get('line1')
        or addr.get('address_line1')
        or addr.get('address_line')
        or addr.get('address')
        or addr.get('street')
        or ''
    )
    if not line1 and (addr.get('houseFlatNo') or addr.get('streetArea')):
        line1 = ', '.join(p for p in [addr.get('houseFlatNo', ''), addr.get('streetArea', '')] if p)
    landmark = addr.get('landmark') or addr.get('address_line2') or addr.get('line2') or ''
    city = addr.get('city') or ''
    state = addr.get('state') or ''
    pincode = ''.join(filter(str.isdigit, str(addr.get('pincode') or '')))[:6]

    items_list = []
    subtotal = Decimal('0.00')
    total_units = 0
    for oi in order.items.select_related('item', 'item__hsn_code').order_by('id'):
        line_total = Decimal(oi.total_price or '0.00')
        subtotal += line_total
        qty = int(oi.quantity or 1)
        total_units += qty
        hsn = oi.item.hsn_code.code if (oi.item and oi.item.hsn_code) else ''
        items_list.append({
            'name': oi.item_name,
            'uid': oi.item_uid,
            'hsn': hsn,
            'quantity': qty,
            'unit_price': float(oi.unit_price),
            'total_price': float(line_total),
        })

    awb_b64 = ""
    if shipment.awb_number:
        try:
            png_buf = generate_awb_barcode_image(shipment.awb_number)
            awb_b64 = "data:image/png;base64," + base64.b64encode(png_buf.getvalue()).decode('ascii')
        except Exception:
            awb_b64 = ""

    approved_dt = timezone.localtime(shipment.approved_at) if shipment.approved_at else timezone.localtime(shipment.created_at)

    return {
        'shipment_id': shipment.id,
        'receipt_number': shipment.receipt_number or f"DLV-{shipment.id:06d}",
        'order_number': order.order_number,
        'tracking_id': order.tracking_id,
        'awb_number': shipment.awb_number,
        'awb_barcode_data_uri': awb_b64,
        'courier_name': shipment.courier_name or 'NimbusPost Courier',
        'service_type': shipment.service_type or 'Surface',
        'routing_code': shipment.routing_code or f"ZONE-{order.shipping_zone or 'D'}",
        'shipping_zone': order.shipping_zone or 'D',
        'payment_type': shipment.payment_type,
        'payment_method_label': 'CASH ON DELIVERY (COD)' if shipment.payment_type == DeliveryShipment.PAYMENT_COD else 'PREPAID (DO NOT COLLECT CASH)',
        'cod_amount': float(shipment.cod_amount or 0),
        'declared_value': float(shipment.declared_value or order.total_amount or 0),
        'shipping_fee': float(order.shipping_fee or 0),
        'items_subtotal': float(subtotal),
        'total_units': total_units,
        'package_weight_grams': float(shipment.package_weight_grams or 0),
        'package_weight_kg': round(float(shipment.package_weight_grams or 0) / 1000.0, 3),
        'dimensions_cm': {
            'length': float(shipment.package_length_cm or 0),
            'breadth': float(shipment.package_breadth_cm or 0),
            'height': float(shipment.package_height_cm or 0),
        },
        'approved_by_name': shipment.approved_by_name or (shipment.approved_by.name if shipment.approved_by else 'Store Staff'),
        'approved_by_staff_id': shipment.approved_by_staff_id or (shipment.approved_by.staff_id if shipment.approved_by else ''),
        'approved_at': shipment.approved_at.isoformat() if shipment.approved_at else None,
        'dispatch_date_str': approved_dt.strftime('%d-%m-%Y'),
        'dispatch_time_str': approved_dt.strftime('%I:%M %p'),
        'etd': shipment.etd or '',
        'receipt_printed_count': shipment.receipt_printed_count,
        'consignee': {
            'name': recipient_name,
            'phone': recipient_phone,
            'alternate_phone': alt_phone,
            'address_line': line1,
            'landmark': landmark,
            'city': city,
            'state': state,
            'pincode': pincode,
        },
        'store': {
            'name': store.name,
            'warehouse_name': wh.nimbus_warehouse_name,
            'address': wh.pickup_address or store.address,
            'city': wh.pickup_city or store.city,
            'state': wh.pickup_state or store.state,
            'pincode': wh.pickup_pincode or store.pincode,
            'phone': wh.contact_phone or store.phone,
            'gst_number': store.gst_number,
        },
        'items': items_list,
    }


def _wrap_text_lines(text: str, measure_fn, max_width: float) -> list[str]:
    words = str(text or '').split()
    if not words:
        return []
    lines = []
    current = words[0]
    for w in words[1:]:
        candidate = f"{current} {w}"
        if measure_fn(candidate) <= max_width:
            current = candidate
        else:
            lines.append(current)
            current = w
    lines.append(current)
    return lines


def _generate_4x6_pdf_reportlab(ctx: Dict[str, Any], awb_number: str) -> io.BytesIO:
    from reportlab.lib import colors
    from reportlab.lib.units import inch
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen import canvas

    page_w = 4.0 * inch  # 288 pt
    page_h = 6.0 * inch  # 432 pt
    margin = 10

    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(page_w, page_h))
    c.setTitle(f"Delivery Receipt {ctx['receipt_number']} - {ctx['order_number']}")

    c.setStrokeColor(colors.black)
    c.setLineWidth(1.2)
    c.rect(margin, margin, page_w - 2 * margin, page_h - 2 * margin)

    x_left = margin + 6
    x_right = page_w - margin - 6
    content_w = x_right - x_left
    y = page_h - margin - 6

    pay_box_w = 104
    pay_box_h = 30
    pay_box_x = x_right - pay_box_w
    pay_box_y = y - pay_box_h

    c.setFillColor(colors.black)
    c.rect(pay_box_x, pay_box_y, pay_box_w, pay_box_h, fill=1, stroke=0)
    c.setFillColor(colors.white)
    c.setFont('Helvetica-Bold', 10 if ctx['payment_type'] == 'COD' else 11)
    if ctx['payment_type'] == 'COD':
        c.drawCentredString(pay_box_x + pay_box_w / 2, pay_box_y + 17, "COD: COLLECT")
        c.setFont('Helvetica-Bold', 10)
        c.drawCentredString(pay_box_x + pay_box_w / 2, pay_box_y + 5, f"Rs. {ctx['cod_amount']:.2f}")
    else:
        c.drawCentredString(pay_box_x + pay_box_w / 2, pay_box_y + 16, "PREPAID")
        c.setFont('Helvetica-Bold', 7)
        c.drawCentredString(pay_box_x + pay_box_w / 2, pay_box_y + 6, f"Val: Rs. {ctx['declared_value']:.2f}")

    c.setFillColor(colors.black)
    c.setFont('Helvetica-Bold', 13)
    c.drawString(x_left, y - 11, "WONDER SALE")
    c.setFont('Helvetica-Bold', 7.5)
    c.drawString(x_left, y - 21, "STORE DELIVERY RECEIPT")
    c.setFont('Helvetica', 6.8)
    c.drawString(x_left, y - 30, f"{ctx['courier_name']} ({ctx['service_type']}) | {ctx['routing_code']}")

    y = pay_box_y - 5
    c.setLineWidth(0.9)
    c.line(margin, y, page_w - margin, y)

    y -= 4
    if awb_number:
        png_buf = generate_awb_barcode_image(awb_number)
        img = ImageReader(png_buf)
        bar_w = content_w * 0.88
        bar_h = 34
        c.drawImage(img, x_left + (content_w - bar_w) / 2, y - bar_h, width=bar_w, height=bar_h, preserveAspectRatio=False)
        y -= (bar_h + 9)
        c.setFont('Helvetica-Bold', 9.5)
        c.drawCentredString(page_w / 2, y, f"AWB: {awb_number}")
    else:
        y -= 14
        c.setFont('Helvetica-Bold', 9.5)
        c.drawCentredString(page_w / 2, y, f"RECEIPT: {ctx['receipt_number']}")

    y -= 10
    c.setFont('Helvetica-Bold', 7.2)
    c.drawString(x_left, y, f"Order: #{ctx['order_number']}")
    c.drawRightString(x_right, y, f"Receipt: {ctx['receipt_number']}  |  {ctx['dispatch_date_str']}")

    y -= 5
    c.line(margin, y, page_w - margin, y)

    y -= 10
    cons = ctx['consignee']
    c.setFont('Helvetica-Bold', 7.2)
    c.drawString(x_left, y, "DELIVER TO (CONSIGNEE):")
    if cons['pincode']:
        c.setFont('Helvetica-Bold', 10)
        c.drawRightString(x_right, y - 1, f"PIN: {cons['pincode']}")

    y -= 11
    c.setFont('Helvetica-Bold', 10)
    c.drawString(x_left, y, str(cons['name'])[:42])
    y -= 10
    c.setFont('Helvetica', 8)
    addr_full = cons['address_line']
    if cons['landmark']:
        addr_full = f"{addr_full}, {cons['landmark']}"
    for line in _wrap_text_lines(addr_full, lambda t: c.stringWidth(t, 'Helvetica', 8), content_w)[:2]:
        c.drawString(x_left, y, line)
        y -= 9.5

    city_state = ", ".join(p for p in [cons['city'], cons['state']] if p)
    if city_state:
        c.setFont('Helvetica-Bold', 8)
        c.drawString(x_left, y, f"{city_state} - {cons['pincode']}")
        y -= 9.5

    phones = f"Ph: {cons['phone']}" + (f" / Alt: {cons['alternate_phone']}" if cons['alternate_phone'] else "")
    c.setFont('Helvetica-Bold', 8)
    c.drawString(x_left, y, phones)

    y -= 5
    c.line(margin, y, page_w - margin, y)

    y -= 9
    split_x = x_left + content_w * 0.57
    store = ctx['store']
    c.setFont('Helvetica-Bold', 6.8)
    c.drawString(x_left, y, "SHIPPED FROM / RETURN TO:")
    c.drawString(split_x + 4, y, "PACKAGE & APPROVAL:")

    y_left = y - 9
    c.setFont('Helvetica-Bold', 7.5)
    c.drawString(x_left, y_left, str(store['name'])[:32])
    y_left -= 8.5
    c.setFont('Helvetica', 6.8)
    for line in _wrap_text_lines(
        f"{store['address']}, {store['city']} - {store['pincode']}",
        lambda t: c.stringWidth(t, 'Helvetica', 6.8),
        split_x - x_left - 4,
    )[:2]:
        c.drawString(x_left, y_left, line)
        y_left -= 8
    c.drawString(x_left, y_left, f"Ph: {store['phone']} | GST: {store['gst_number'] or 'N/A'}")

    y_right = y - 9
    dims = ctx['dimensions_cm']
    c.setFont('Helvetica', 6.8)
    c.drawString(split_x + 4, y_right, f"Wt: {ctx['package_weight_grams']:.0f}g ({ctx['package_weight_kg']:.2f}kg)")
    y_right -= 8.5
    c.drawString(split_x + 4, y_right, f"Dim: {dims['length']:.0f}x{dims['breadth']:.0f}x{dims['height']:.0f} cm")
    y_right -= 8.5
    c.drawString(split_x + 4, y_right, f"Appr: {ctx['approved_by_name'][:18]}")
    y_right -= 8
    c.drawString(split_x + 4, y_right, f"Time: {ctx['dispatch_time_str']} | Box 1/1")

    y = min(y_left, y_right) - 5
    c.line(margin, y, page_w - margin, y)

    y -= 9
    c.setFont('Helvetica-Bold', 7)
    c.drawString(x_left, y, "ITEM / SKU")
    c.drawRightString(x_right - 72, y, "HSN")
    c.drawRightString(x_right - 44, y, "QTY")
    c.drawRightString(x_right, y, "AMT (Rs.)")
    y -= 3
    c.setLineWidth(0.5)
    c.line(x_left, y, x_right, y)

    max_rows = 5
    for it in ctx['items'][:max_rows]:
        y -= 9
        c.setFont('Helvetica', 6.8)
        c.drawString(x_left, y, str(it['name'])[:26])
        c.drawRightString(x_right - 72, y, str(it['hsn'] or '-')[:8])
        c.drawRightString(x_right - 44, y, str(it['quantity']))
        c.drawRightString(x_right, y, f"{it['total_price']:.2f}")

    if len(ctx['items']) > max_rows:
        y -= 8.5
        c.setFont('Helvetica-Oblique', 6.5)
        c.drawString(x_left, y, f"+ {len(ctx['items']) - max_rows} more item(s) inside package")

    y -= 5
    c.line(x_left, y, x_right, y)
    y -= 9
    c.setFont('Helvetica-Bold', 7.2)
    c.drawString(x_left, y, f"Units: {ctx['total_units']} | Ship: Rs.{ctx['shipping_fee']:.2f}")
    c.drawRightString(x_right, y, f"TOTAL: Rs. {ctx['declared_value']:.2f}")

    footer_y = margin + 26
    c.setLineWidth(0.9)
    c.line(margin, footer_y + 12, page_w - margin, footer_y + 12)
    c.setFont('Helvetica', 6.5)
    c.drawString(x_left, footer_y + 3, "Packed & Checked By: _________________")
    c.drawRightString(x_right, footer_y + 3, "Rider Sign / Time: _________________")
    c.setFont('Helvetica-Bold', 6.5)
    c.drawCentredString(
        page_w / 2,
        margin + 6,
        f"If undelivered, return to {store['name']} ({store['pincode']}) | Ph: {store['phone']}",
    )

    c.showPage()
    c.save()
    buf.seek(0)
    return buf


def _load_pil_font(size: int, bold: bool = False):
    candidates = [
        '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf' if bold else '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
        '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf' if bold else '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    ]
    for path in candidates:
        try:
            return ImageFont.truetype(path, size=size)
        except Exception:
            continue
    return ImageFont.load_default()


def _generate_4x6_pdf_pillow(ctx: Dict[str, Any], awb_number: str) -> io.BytesIO:
    """
    300-DPI 4 x 6 inch (1200 x 1800 px) PDF generator using Pillow when ReportLab is unavailable.
    """
    W, H = 1200, 1800  # 4in x 6in @ 300 DPI
    margin = 36
    pad = 24
    x_left = margin + pad
    x_right = W - margin - pad
    content_w = x_right - x_left

    img = Image.new('RGB', (W, H), 'white')
    draw = ImageDraw.Draw(img)

    f_title = _load_pil_font(46, bold=True)
    f_h2 = _load_pil_font(32, bold=True)
    f_bold = _load_pil_font(26, bold=True)
    f_reg = _load_pil_font(24, bold=False)
    f_sm = _load_pil_font(21, bold=False)
    f_sm_bold = _load_pil_font(22, bold=True)

    # Outer border
    draw.rectangle([margin, margin, W - margin, H - margin], outline='black', width=4)

    y = margin + 20
    # Payment badge box on top right
    pay_w, pay_h = 360, 110
    pay_x = x_right - pay_w
    draw.rectangle([pay_x, y, x_right, y + pay_h], fill='black')
    if ctx['payment_type'] == 'COD':
        draw.text((pay_x + pay_w / 2, y + 32), "COD: COLLECT", fill='white', font=f_h2, anchor='mm')
        draw.text((pay_x + pay_w / 2, y + 76), f"Rs. {ctx['cod_amount']:.2f}", fill='white', font=f_h2, anchor='mm')
    else:
        draw.text((pay_x + pay_w / 2, y + 34), "PREPAID", fill='white', font=f_h2, anchor='mm')
        draw.text((pay_x + pay_w / 2, y + 78), f"Val: Rs. {ctx['declared_value']:.2f}", fill='white', font=f_sm_bold, anchor='mm')

    draw.text((x_left, y + 4), "WONDER SALE", fill='black', font=f_title)
    draw.text((x_left, y + 58), "STORE DELIVERY RECEIPT", fill='black', font=f_sm_bold)
    draw.text((x_left, y + 88), f"{ctx['courier_name']} ({ctx['service_type']}) | {ctx['routing_code']}", fill='black', font=f_sm)

    y += pay_h + 18
    draw.line([margin, y, W - margin, y], fill='black', width=3)

    # AWB Barcode
    y += 16
    if awb_number:
        bar_buf = generate_awb_barcode_image(awb_number)
        bar_img = Image.open(bar_buf).convert('RGB')
        bar_target_w = int(content_w * 0.88)
        bar_target_h = 135
        bar_img = bar_img.resize((bar_target_w, bar_target_h), Image.Resampling.NEAREST)
        img.paste(bar_img, (x_left + (content_w - bar_target_w) // 2, y))
        y += bar_target_h + 12
        draw.text((W / 2, y + 16), f"AWB: {awb_number}", fill='black', font=f_h2, anchor='mm')
        y += 40
    else:
        draw.text((W / 2, y + 24), f"RECEIPT: {ctx['receipt_number']}", fill='black', font=f_h2, anchor='mm')
        y += 54

    draw.text((x_left, y), f"Order: #{ctx['order_number']}", fill='black', font=f_sm_bold)
    draw.text((x_right, y), f"Receipt: {ctx['receipt_number']} | {ctx['dispatch_date_str']}", fill='black', font=f_sm_bold, anchor='ra')
    y += 36
    draw.line([margin, y, W - margin, y], fill='black', width=3)

    # Consignee
    y += 16
    cons = ctx['consignee']
    draw.text((x_left, y), "DELIVER TO (CONSIGNEE):", fill='black', font=f_sm_bold)
    if cons['pincode']:
        draw.text((x_right, y), f"PIN: {cons['pincode']}", fill='black', font=f_h2, anchor='ra')
    y += 38
    draw.text((x_left, y), str(cons['name'])[:40], fill='black', font=f_h2)
    y += 40
    addr_full = cons['address_line'] + (f", {cons['landmark']}" if cons['landmark'] else "")
    for line in _wrap_text_lines(addr_full, lambda t: draw.textlength(t, font=f_reg), content_w)[:2]:
        draw.text((x_left, y), line, fill='black', font=f_reg)
        y += 32
    city_state = ", ".join(p for p in [cons['city'], cons['state']] if p)
    if city_state:
        draw.text((x_left, y), f"{city_state} - {cons['pincode']}", fill='black', font=f_bold)
        y += 34
    phones = f"Ph: {cons['phone']}" + (f" / Alt: {cons['alternate_phone']}" if cons['alternate_phone'] else "")
    draw.text((x_left, y), phones, fill='black', font=f_bold)
    y += 40
    draw.line([margin, y, W - margin, y], fill='black', width=3)

    # Store + Metadata
    y += 16
    split_x = x_left + int(content_w * 0.56)
    store = ctx['store']
    draw.text((x_left, y), "SHIPPED FROM / RETURN TO:", fill='black', font=f_sm_bold)
    draw.text((split_x + 12, y), "PACKAGE & APPROVAL:", fill='black', font=f_sm_bold)
    y_l = y + 32
    draw.text((x_left, y_l), str(store['name'])[:30], fill='black', font=f_bold)
    y_l += 32
    for line in _wrap_text_lines(
        f"{store['address']}, {store['city']} - {store['pincode']}",
        lambda t: draw.textlength(t, font=f_sm),
        split_x - x_left - 16,
    )[:2]:
        draw.text((x_left, y_l), line, fill='black', font=f_sm)
        y_l += 28
    draw.text((x_left, y_l), f"Ph: {store['phone']} | GST: {store['gst_number'] or 'N/A'}", fill='black', font=f_sm)

    dims = ctx['dimensions_cm']
    y_r = y + 32
    draw.text((split_x + 12, y_r), f"Wt: {ctx['package_weight_grams']:.0f}g ({ctx['package_weight_kg']:.2f}kg)", fill='black', font=f_sm)
    y_r += 28
    draw.text((split_x + 12, y_r), f"Dim: {dims['length']:.0f}x{dims['breadth']:.0f}x{dims['height']:.0f} cm", fill='black', font=f_sm)
    y_r += 28
    draw.text((split_x + 12, y_r), f"Appr: {ctx['approved_by_name'][:18]}", fill='black', font=f_sm)
    y_r += 28
    draw.text((split_x + 12, y_r), f"Time: {ctx['dispatch_time_str']} | Box 1/1", fill='black', font=f_sm)

    y = max(y_l, y_r) + 34
    draw.line([margin, y, W - margin, y], fill='black', width=3)

    # Items Table
    y += 16
    draw.text((x_left, y), "ITEM / SKU", fill='black', font=f_sm_bold)
    draw.text((x_right - 250, y), "HSN", fill='black', font=f_sm_bold, anchor='ra')
    draw.text((x_right - 150, y), "QTY", fill='black', font=f_sm_bold, anchor='ra')
    draw.text((x_right, y), "AMT (Rs.)", fill='black', font=f_sm_bold, anchor='ra')
    y += 30
    draw.line([x_left, y, x_right, y], fill='black', width=2)
    y += 10
    for it in ctx['items'][:5]:
        draw.text((x_left, y), str(it['name'])[:26], fill='black', font=f_sm)
        draw.text((x_right - 250, y), str(it['hsn'] or '-')[:8], fill='black', font=f_sm, anchor='ra')
        draw.text((x_right - 150, y), str(it['quantity']), fill='black', font=f_sm, anchor='ra')
        draw.text((x_right, y), f"{it['total_price']:.2f}", fill='black', font=f_sm, anchor='ra')
        y += 30
    if len(ctx['items']) > 5:
        draw.text((x_left, y), f"+ {len(ctx['items']) - 5} more item(s) inside package", fill='black', font=f_sm)
        y += 28

    y += 8
    draw.line([x_left, y, x_right, y], fill='black', width=2)
    y += 14
    draw.text((x_left, y), f"Units: {ctx['total_units']} | Ship: Rs.{ctx['shipping_fee']:.2f}", fill='black', font=f_bold)
    draw.text((x_right, y), f"TOTAL: Rs. {ctx['declared_value']:.2f}", fill='black', font=f_bold, anchor='ra')

    # Bottom footer
    footer_y = H - margin - 110
    draw.line([margin, footer_y, W - margin, footer_y], fill='black', width=3)
    draw.text((x_left, footer_y + 20), "Packed & Checked By: _______________", fill='black', font=f_sm)
    draw.text((x_right, footer_y + 20), "Rider Sign / Time: _______________", fill='black', font=f_sm, anchor='ra')
    draw.text(
        (W / 2, H - margin - 34),
        f"If undelivered, return to {store['name']} ({store['pincode']}) | Ph: {store['phone']}",
        fill='black',
        font=f_sm_bold,
        anchor='mm',
    )

    out_buf = io.BytesIO()
    img.save(out_buf, format='PDF', resolution=300.0)
    out_buf.seek(0)
    return out_buf


def generate_4x6_receipt_pdf(shipment: DeliveryShipment) -> io.BytesIO:
    """
    Generates an exact 4 x 6 inch store delivery receipt PDF.
    Uses ReportLab vector PDF when installed, falling back seamlessly to 300-DPI Pillow PDF.
    """
    ctx = build_delivery_receipt_context(shipment)
    try:
        return _generate_4x6_pdf_reportlab(ctx, shipment.awb_number)
    except ImportError:
        return _generate_4x6_pdf_pillow(ctx, shipment.awb_number)
