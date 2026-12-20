/** Toasts after assign: Gmail / WhatsApp / Telegram outcomes from the API meta. */
export function vendorAssignNotifyToasts(note, toast) {
  if (!note || note.error) return;
  if (note.email === 'sent') toast.success('Vendor email sent');
  else if (note.email === 'failed') toast.error('Vendor email failed. Assign is saved — check Gmail in Settings › Notifications.');
  else if (note.emailReason === 'no_email') toast('Add this vendor’s email on Vendors to send Gmail');
  else if (note.emailReason === 'off') toast('Vendor Order email is off in Settings › Notifications');

  if (note.whatsapp === 'sent') toast.success('Vendor WhatsApp sent');
  else if (note.whatsapp === 'failed' || note.whatsappReason === 'no_template') {
    toast.error(
      note.whatsappReason === 'no_template'
        ? 'Vendor WhatsApp needs an approved Interakt Template (24h window). Save it in Settings › Notifications › WhatsApp.'
        : 'Vendor WhatsApp failed (often outside the 24h window). Save an Interakt Template name in Settings › Notifications › WhatsApp.',
    );
  } else if (note.whatsappReason === 'no_phone') toast('Add this vendor’s phone on Vendors to send WhatsApp');
  else if (note.whatsappReason === 'off') toast('Vendor Order WhatsApp is off in Settings › Notifications');

  if (note.telegram === 'no_bot_token') toast('Save the Telegram bot token on Notifications');
  if (note.telegram === 'no_chat_id') toast('Add this vendor’s Telegram group chat id');
  if (note.telegram === 'failed') toast.error('Telegram did not send. The assign is saved. Assign again to retry.');
}
