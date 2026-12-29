document.addEventListener('DOMContentLoaded', function() {
    const confirmInput = document.getElementById('confirm-email-field');
    const deleteProfileBtn = document.getElementById('deleteProfileBtn');
    const currentUserEmailElement = document.getElementById('current_user_email');
    const currentUserEmail = currentUserEmailElement ? currentUserEmailElement.value : '';
    
    if (confirmInput && deleteProfileBtn) {
        deleteProfileBtn.disabled = true;
        
        const successor = document.getElementById('email-successor');
        const validate = () => {
            const enteredEmail = confirmInput.value;
            
            if (enteredEmail === currentUserEmail) {
                deleteProfileBtn.disabled = !!successor && !successor.value;
                confirmInput.classList.remove('input-invalid');
                confirmInput.classList.add('input-valid');
            } else {
                deleteProfileBtn.disabled = true;
                confirmInput.classList.remove('input-valid');
                confirmInput.classList.toggle('input-invalid', enteredEmail.length > 0);
            }
        };
        confirmInput.addEventListener('input', validate);
        successor?.addEventListener('change', validate);
        validate();
    }
    
    if (document.getElementById('deleteProfileBtn')) {
        initConfirmModal({
            triggerId: 'deleteProfileBtn',
            formId: 'deleteProfile_form',
            modalId: 'confirmModal',
            yesId: 'confirmYes',
            noId: 'confirmNo',
            textId: 'modal-text',
            modalText: 'Вы действительно хотите удалить свой профиль в EnPlans?',
            textSecondId: 'modal-text-second',
            modalTextSecond: document.getElementById('email-successor')
                ? 'Почта организации перейдёт выбранному ответственному. Удаление нельзя отменить.'
                : 'Это действие нельзя будет отменить.',
            yesText: 'Да, удалить'
        });
    }

    // Переключение вкладок (.profile-tabs/.profile-tab-panel) теперь общее
    // для всех страниц — см. initProfileTabs() в base.js.
});

