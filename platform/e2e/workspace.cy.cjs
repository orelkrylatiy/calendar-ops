describe('Calendar Ops personal calendar', () => {
  it('creates a calendar and event, shares a read-only page, and fits mobile', () => {
    cy.viewport(1440, 900)
    cy.visit('/')
    cy.get('input[name=username]').type('owner')
    cy.get('input[name=password]').type('local-browser-test-password', { log: false })
    cy.contains('button', 'Войти').click()
    cy.contains('h1', 'Мой календарь').should('be.visible')
    cy.get('.sx__calendar-wrapper').should('exist')

    cy.contains('button', '+ Новый календарь').click()
    cy.get('dialog input[name=name]').type('Работа')
    cy.contains('dialog button', 'Сохранить').click()
    cy.contains('.calendar-toggle', 'Работа').should('be.visible')

    cy.contains('button', '+ Событие').click()
    cy.get('dialog input[name=title]').type('Встреча с командой')
    cy.get('dialog input[name=location]').type('Berlin')
    cy.contains('dialog button', 'Сохранить').click()
    cy.contains('.sx__calendar-wrapper', 'Встреча с командой').should('exist')

    cy.contains('button', '+ Событие').click()
    cy.get('dialog input[name=title]').type('День рождения')
    cy.get('dialog input[name=all_day]').check()
    cy.get('dialog input[name=start_date]').invoke('val').then(date => {
      cy.get('dialog input[name=end_date]').clear().type(date)
    })
    cy.contains('dialog button', 'Сохранить').click()
    cy.contains('.sx__date-grid-event', 'День рождения').should('exist')

    cy.contains('button', 'Настройки').click()
    cy.get('.share-form input[name=name]').clear().type('Моё публичное расписание')
    cy.contains('.share-form button', 'Создать ссылку').click()
    cy.get('input[aria-label="Ссылка на расписание"]').should('exist').invoke('val').then(link => {
      const url = new URL(link, window.location.origin)
      cy.visit(url.href)
      cy.contains('h1', 'Расписание').should('be.visible')
      cy.contains('.sx__calendar-wrapper', 'Встреча с командой').should('exist')
    })

    cy.visit('/')
    cy.viewport(390, 844)
    cy.get('.mobile-nav').should('be.visible')
    cy.get('.calendar-host').should('be.visible')
    cy.document().then(doc => {
      expect(doc.documentElement.scrollWidth).to.be.lte(391)
    })

    cy.intercept('POST', '/api/v1/sync', { forceNetworkError: true }).as('offlineSync')
    cy.contains('button', '+ Событие').click()
    cy.get('dialog input[name=title]').type('Офлайн событие')
    cy.contains('dialog button', 'Сохранить').click()
    cy.wait('@offlineSync')
    cy.get('.status-strip.offline').should('be.visible')
    cy.get('.pending-count').should('contain', '1')
    cy.contains('.sx__calendar-wrapper', 'Офлайн событие').should('exist')
  })
})
