"""
Fragman WhatsApp & Fallback PDF Receipt Generator.
Cloned from inventory.whatsapp_service with 100% Fragman branding (wordmark + FragmanStoreConfig).
"""
import io
import os
import logging
import requests
from django.utils import timezone

from .models import FragmanStoreConfig

logger = logging.getLogger('wondersale')

WORDMARK_PATH = os.path.join(os.path.dirname(__file__), 'assets', 'fragman-wordmark.png')


def generate_fragman_invoice_pdf_buffer(order) -> bytes:
    from reportlab.lib.pagesizes import mm
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image as RLImage
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib import colors

    cfg = FragmanStoreConfig.get_active_config()
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=(78 * mm, 297 * mm),
        rightMargin=3 * mm,
        leftMargin=3 * mm,
        topMargin=4 * mm,
        bottomMargin=4 * mm,
    )
    styles = getSampleStyleSheet()
    tagline_style = ParagraphStyle('FragmanTagline', parent=styles['Normal'], fontSize=7, alignment=1, textColor=colors.HexColor('#374151'))
    meta_style = ParagraphStyle('FragmanMeta', parent=styles['Normal'], fontSize=6.8, leading=9, alignment=1)
    text_style = ParagraphStyle('FragmanText', parent=styles['Normal'], fontSize=7, leading=9.5)
    text_bold = ParagraphStyle('FragmanBold', parent=styles['Normal'], fontSize=7, leading=9.5)
    text_right = ParagraphStyle('FragmanRight', parent=styles['Normal'], fontSize=7, leading=9.5, alignment=2)

    elements = []
    if os.path.exists(WORDMARK_PATH):
        try:
            elements.append(RLImage(WORDMARK_PATH, width=42 * mm, height=7 * mm, kind='proportional'))
            elements.append(Spacer(1, 2))
        except Exception:
            elements.append(Paragraph(f"<b>{cfg.store_name or 'FRAGMAN'}</b>", ParagraphStyle('FH', parent=styles['Normal'], fontSize=13, alignment=1)))
    else:
        elements.append(Paragraph(f"<b>{cfg.store_name or 'FRAGMAN'}</b>", ParagraphStyle('FH', parent=styles['Normal'], fontSize=13, alignment=1)))

    is_exchange = bool(order.is_exchange or str(order.invoice_number or '').startswith('FRG-EXC-'))
    is_return = bool(not is_exchange and (str(order.invoice_number or '').startswith('FRG-RET-') or order.status == 'refunded'))
    tagline_text = 'RETURN & EXCHANGE INVOICE' if is_exchange else ('RETURN & REFUND VOUCHER' if is_return else (cfg.tagline or 'FINE FRAGRANCES & PERFUMERY'))
    elements.append(Paragraph(tagline_text, tagline_style))
    if cfg.address or cfg.phone:
        contact_line = ". ".join([p for p in [cfg.address, f"M-{cfg.phone}" if cfg.phone else ''] if p])
        elements.append(Paragraph(contact_line, meta_style))
    elements.append(Spacer(1, 4))

    local_dt = timezone.localtime(order.created_at) if order.created_at else timezone.localtime()
    elements.append(Table(
        [
            [Paragraph(f"<b>INVOICE NO. {order.invoice_number}</b>", text_bold), Paragraph(f"<b>Date: {local_dt.strftime('%d-%m-%Y')}</b>", text_right)],
            [Paragraph(f"Name: {order.customer_name or 'Walk-in Customer'}", text_style), Paragraph(f"Time: {local_dt.strftime('%I:%M %p')}", text_right)],
            [Paragraph(f"GST NO: {cfg.gst_number or 'N/A'}", text_style), Paragraph(f"Mode: {str(order.payment_method or 'cash').upper()}", text_right)],
        ],
        colWidths=[42 * mm, 30 * mm],
    ))
    elements.append(Spacer(1, 4))

    rows = [[Paragraph('<b>Item / Batch</b>', text_bold), Paragraph('<b>Qty</b>', text_right), Paragraph('<b>Amt</b>', text_right)]]
    for it in order.items.all():
        batch_info = f" ({it.batch_number_snapshot})" if it.batch_number_snapshot else ''
        rows.append([
            Paragraph(f"{it.item_name}{batch_info}", text_style),
            Paragraph(str(it.quantity), text_right),
            Paragraph(f"Rs.{float(it.total_price or 0):.2f}", text_right),
        ])
    tbl = Table(rows, colWidths=[40 * mm, 12 * mm, 20 * mm])
    tbl.setStyle(TableStyle([
        ('LINEABOVE', (0, 0), (-1, 0), 0.6, colors.black),
        ('LINEBELOW', (0, 0), (-1, 0), 0.6, colors.black),
        ('LINEBELOW', (0, -1), (-1, -1), 0.6, colors.black),
    ]))
    elements.append(tbl)
    elements.append(Spacer(1, 4))
    elements.append(Paragraph(f"<b>GRAND TOTAL: Rs.{float(order.total_amount or 0):.2f}</b>", text_right))
    doc.build(elements)
    return buf.getvalue()


def send_fragman_whatsapp_receipt(order, pdf_bytes=None):
    """
    Sends Fragman bill PDF to customer via Meta WhatsApp Cloud API using Fragman branding.
    """
    access_token = os.getenv('META_WHATSAPP_ACCESS_TOKEN', '').strip()
    phone_id = os.getenv('META_WHATSAPP_PHONE_NUMBER_ID', '').strip()
    if not access_token or not phone_id:
        return False, {}, "Meta WhatsApp credentials are not configured on the server."

    clean_phone = ''.join(filter(str.isdigit, str(order.customer_phone or '')))
    if len(clean_phone) == 10:
        clean_phone = f'91{clean_phone}'
    if not clean_phone:
        return False, {}, "Customer does not have a valid phone number."

    if not pdf_bytes:
        pdf_bytes = generate_fragman_invoice_pdf_buffer(order)

    graph_version = os.getenv('META_WHATSAPP_API_VERSION', 'v21.0')
    media_url = f'https://graph.facebook.com/{graph_version}/{phone_id}/media'
    headers = {'Authorization': f'Bearer {access_token}'}

    is_exchange = bool(order.is_exchange or str(order.invoice_number or '').startswith('FRG-EXC-'))
    is_return = bool(not is_exchange and (str(order.invoice_number or '').startswith('FRG-RET-') or order.status == 'refunded'))
    if is_exchange:
        filename = f'Fragman_Exchange_Invoice_{order.invoice_number}.pdf'
    elif is_return:
        filename = f'Fragman_Return_Voucher_{order.invoice_number}.pdf'
    else:
        filename = f'Fragman_Bill_{order.invoice_number}.pdf'

    try:
        upload_res = requests.post(
            media_url,
            headers=headers,
            files={'file': (filename, pdf_bytes, 'application/pdf')},
            data={'messaging_product': 'whatsapp', 'type': 'application/pdf'},
            timeout=20,
        )
        upload_data = upload_res.json()
        if upload_res.status_code != 200 or 'id' not in upload_data:
            return False, upload_data, upload_data.get('error', {}).get('message', 'Media upload failed')

        media_id = upload_data['id']
        msg_url = f'https://graph.facebook.com/{graph_version}/{phone_id}/messages'
        cfg = FragmanStoreConfig.get_active_config()
        payload = {
            'messaging_product': 'whatsapp',
            'to': clean_phone,
            'type': 'document',
            'document': {
                'id': media_id,
                'filename': filename,
                'caption': f"Thank you for shopping with {cfg.store_name or 'FRAGMAN'}! Invoice #{order.invoice_number} (Rs.{float(order.total_amount or 0):.2f})",
            },
        }
        msg_res = requests.post(msg_url, headers={**headers, 'Content-Type': 'application/json'}, json=payload, timeout=20)
        msg_data = msg_res.json()
        if msg_res.status_code not in (200, 201):
            return False, msg_data, msg_data.get('error', {}).get('message', 'Failed to send WhatsApp document')
        return True, msg_data, f"Bill #{order.invoice_number} sent via WhatsApp!"
    except Exception as exc:
        logger.exception("Fragman WhatsApp send error")
        return False, {}, str(exc)
