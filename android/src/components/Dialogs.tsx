import { useState } from 'react';
import { Button, Dialog, HelperText, Portal, Text, TextInput } from 'react-native-paper';

import { tm, tw } from '../core/i18n';

interface TextDialogProps {
    visible: boolean;
    title: string;
    label?: string;
    initial?: string;
    multiline?: boolean;
    /** Fehlertext zur aktuellen Eingabe (z. B. Name vergeben) — sperrt OK. */
    validate?: (value: string) => string | null;
    onSubmit: (value: string) => void;
    onDismiss: () => void;
}

/** Ein Textfeld in einem Dialog — Anlegen/Umbenennen/Beschreibung. Erst beim Öffnen gemountet (Aufrufer), darum State ohne Reset. */
export function TextDialog({ visible, title, label, initial = '', multiline, validate, onSubmit, onDismiss }: TextDialogProps) {
    const [value, setValue] = useState(initial);
    const trimmed = value.trim();
    const error = trimmed ? validate?.(trimmed) ?? null : null;
    const submit = () => {
        if (!trimmed || error) return;
        onSubmit(trimmed);
    };
    return (
        <Portal>
            <Dialog visible={visible} onDismiss={onDismiss}>
                <Dialog.Title>{title}</Dialog.Title>
                <Dialog.Content>
                    <TextInput mode="outlined" dense label={label ?? tm('name')} value={value} onChangeText={setValue} autoFocus multiline={multiline} onSubmitEditing={multiline ? undefined : submit} />
                    <HelperText type="error" visible={!!error}>{error ?? ''}</HelperText>
                </Dialog.Content>
                <Dialog.Actions>
                    <Button onPress={onDismiss}>{tw('common:cancel')}</Button>
                    <Button onPress={submit} disabled={!trimmed || !!error}>{tw('common:save')}</Button>
                </Dialog.Actions>
            </Dialog>
        </Portal>
    );
}

interface ConfirmDialogProps {
    visible: boolean;
    title: string;
    text: string;
    confirmLabel?: string;
    destructive?: boolean;
    onConfirm: () => void;
    onDismiss: () => void;
}

export function ConfirmDialog({ visible, title, text, confirmLabel, destructive, onConfirm, onDismiss }: ConfirmDialogProps) {
    return (
        <Portal>
            <Dialog visible={visible} onDismiss={onDismiss}>
                <Dialog.Title>{title}</Dialog.Title>
                <Dialog.Content>
                    <Text>{text}</Text>
                </Dialog.Content>
                <Dialog.Actions>
                    <Button onPress={onDismiss}>{tw('common:cancel')}</Button>
                    <Button onPress={onConfirm} textColor={destructive ? '#c62828' : undefined}>{confirmLabel ?? tm('delete')}</Button>
                </Dialog.Actions>
            </Dialog>
        </Portal>
    );
}
