const Sale = require('../models/Sale');

const generateTicketNumber = async () => {
  // Extraemos el valor numérico del ticket (ej: "T-10000" -> 10000)
  // y ordenamos por ese número. Ordenar por el string falla al pasar de
  // T-9999 a T-10000 porque "T-9999" es mayor lexicográficamente.
  const lastTickets = await Sale.aggregate([
    { $match: { numeroTicket: /^T-\d+$/ } },
    {
      $project: {
        numero: {
          $toInt: { $arrayElemAt: [{ $split: ['$numeroTicket', '-'] }, 1] }
        }
      }
    },
    { $sort: { numero: -1 } },
    { $limit: 1 }
  ]);

  const lastNumber = lastTickets.length > 0 ? lastTickets[0].numero : 0;
  const nextNumber = lastNumber + 1;

  return `T-${nextNumber.toString().padStart(4, '0')}`;
};

module.exports = generateTicketNumber;
